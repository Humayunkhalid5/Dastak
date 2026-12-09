require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const crypto = require('crypto');
const paymentController = require('./controllers/paymentController');
const { compressJson } = require('./utils/compression');
const { rateLimit } = require('./middleware/rateLimit');
const logger = require('./utils/logger');
const { captureException } = require('./utils/sentry');
const { redisStatus } = require('./config/redis');
const { queueMode } = require('./queues');
const { aiStatus } = require('./ai/config');
const { storageDriver, localDir } = require('./utils/storage');

const app = express();
const allowedOrigins = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:5174,http://127.0.0.1:5174')
  .split(',')
  .map((origin) => origin.trim());
const isAllowedOrigin = (origin) => allowedOrigins.includes(origin)
  || (process.env.NODE_ENV !== 'production' && /^http:\/\/(localhost|127\.0\.0\.1):51\d\d$/.test(String(origin || '')));

app.disable('x-powered-by');
const isProduction = process.env.NODE_ENV === 'production';
const signInKey = (req) => `${req.ip}:${String(req.body?.email || '').toLowerCase().trim()}`;

app.use((req, res, next) => {
  // A caller-supplied id is kept only if it is short and plain (no log or header injection).
  const given = String(req.headers['x-request-id'] || '');
  req.requestId = /^[A-Za-z0-9._-]{8,64}$/.test(given) ? given : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  // The API only returns JSON and files; nothing it serves should run scripts or be framed.
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
// Requests per minute for the Super Admin's System traffic page.
app.use(require('./observability/traffic').middleware);
// One JSON log line per request, tagged with the request id above.
app.use(require('pino-http')({
  logger,
  genReqId: (req) => req.requestId,
  customProps: (req) => ({ requestId: req.requestId, userId: req.user?._id ? String(req.user._id) : undefined }),
  autoLogging: { ignore: (req) => req.url === '/api/health' },
  customLogLevel: (req, res, error) => (error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
  serializers: {
    req: (req) => ({ method: req.method, url: req.url }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
}));
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) return callback(null, true);
    // A page on another site may not call the API with the visitor's cookie (CSRF): refused with 403.
    return callback(Object.assign(new Error('Origin is not allowed'), { status: 403, expose: true }));
  },
}));
// Uploaded images when STORAGE_DRIVER=local. The sandboxing CSP stops an
// uploaded SVG from running script if someone opens it directly.
if (storageDriver() === 'local') {
  app.use('/api/uploads', express.static(localDir(), {
    fallthrough: false,
    immutable: true,
    maxAge: '365d',
    setHeaders(res) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  }));
}
app.post('/api/payments/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), (req, res, next) => {
  Promise.resolve(paymentController.stripeWebhook(req, res)).catch(next);
});
// WhatsApp Cloud API webhook: raw body for the signature check (Phase 5.9).
const whatsapp = require('./channels/whatsapp');
app.get('/api/webhooks/whatsapp', whatsapp.verify);
app.post('/api/webhooks/whatsapp', rateLimit({ windowMs: 60_000, max: 600, scope: 'whatsapp' }), express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
  Promise.resolve(whatsapp.receive(req, res)).catch(next);
});
app.use(express.json({ limit: '10mb' }));
app.use('/api', require('./middleware/sanitize').rejectInjection);
app.use('/api', compressJson);
app.use('/api', rateLimit({ windowMs: 60_000, max: isProduction ? 300 : 3000, scope: 'api' }));
app.use(['/api/auth/login', '/api/admin/auth/login', '/api/admin/auth/change-password'], rateLimit({
  windowMs: 15 * 60_000, max: isProduction ? 10 : 25, scope: 'sign-in', key: signInKey, failuresOnly: true,
  message: 'Too many incorrect sign-in attempts for this email.',
}));
// Credential stuffing: many emails tried from one address. Counts failures only, so busy offices are fine.
app.use(['/api/auth/login', '/api/admin/auth/login'], rateLimit({
  windowMs: 15 * 60_000, max: isProduction ? 40 : 200, scope: 'sign-in-ip', failuresOnly: true,
  message: 'Too many incorrect sign-in attempts from this network. Try again in 15 minutes.',
}));
// Guessing the current password from a stolen, signed-in session.
app.use('/api/auth/change-password', rateLimit({
  windowMs: 15 * 60_000, max: 10, scope: 'change-password', failuresOnly: true,
  message: 'Too many incorrect password attempts. Try again in 15 minutes.',
}));
app.use('/api/auth/register', rateLimit({ windowMs: 15 * 60_000, max: isProduction ? 15 : 100, scope: 'register' }));

app.get('/api/health', (req, res) => res.json({
  status: mongoose.connection.readyState === 1 ? 'ok' : 'degraded',
  mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
  database: mongoose.connection.name || 'dastak',
  redis: redisStatus(),
  queue: queueMode(),
  ai: aiStatus(),
  timestamp: new Date().toISOString(),
}));

// Free Raast payments: bank / wallet alerts forwarded by an SMS or email forwarder (X-Webhook-Secret).
app.post('/api/webhooks/payment-transcript', rateLimit({ windowMs: 60_000, max: 120, scope: 'payment-webhook' }), (req, res, next) => {
  Promise.resolve(require('./controllers/raastPaymentController').transcriptWebhook(req, res)).catch(next);
});
app.use('/api', require('./routes/authRoutes'));
app.use('/api', require('./routes/companyRoutes'));
app.use('/api', require('./routes/bookingRoutes'));
app.use('/api', require('./routes/reviewRoutes'));
app.use('/api', require('./routes/trackingRoutes'));
app.use('/api', require('./routes/chatRoutes'));
app.use('/api', require('./routes/assignmentRoutes'));
app.use('/api', require('./routes/inventoryRoutes'));
app.use('/api', require('./routes/serviceRoutes'));
app.use('/api', require('./routes/technicianRoutes'));
app.use('/api', require('./routes/customerRoutes'));
app.use('/api', require('./routes/paymentRoutes'));
app.use('/api', require('./routes/copilotRoutes'));
app.use('/api', require('./routes/invoiceRoutes'));
app.use('/api', require('./routes/notificationRoutes'));
app.use('/api', require('./routes/aiRoutes'));
app.use('/api', require('./routes/teamRoutes'));
app.use('/api/support', rateLimit({ windowMs: 15 * 60_000, max: 10, scope: 'support' }));
app.use('/api', require('./routes/supportRoutes'));
app.use('/api/admin', require('./routes/adminRoutes'));

app.use((req, res) => res.status(404).json({ message: 'Route not found', requestId: req.requestId }));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  // A malformed id (CastError) or invalid field is the caller's mistake, not a server failure.
  const status = error.status || (error.code === 11000 ? 409 : (['ValidationError', 'CastError', 'StrictModeError'].includes(error.name) ? 400 : 500));
  if (error.name === 'CastError') error.message = `Invalid ${error.path || 'id'}`;
  if (status >= 500) {
    logger.error({ requestId: req.requestId, err: error }, 'unhandled request error');
    captureException(error, { requestId: req.requestId, path: req.originalUrl });
  }
  return res.status(status).json({ message: status >= 500 ? 'Unexpected server error' : error.message, requestId: req.requestId });
});

module.exports = app;
