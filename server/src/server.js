require('dotenv').config();
// Before express and mongoose load, so they can be traced (no-op unless OTEL_EXPORTER_OTLP_ENDPOINT is set).
require('./observability/tracing').startTracing('dastak-api');
const http = require('http');
const mongoose = require('mongoose');
const app = require('./app');
const connectDB = require('./config/db');
const { getJwtSecret } = require('./config/security');
const bootstrap = require('./data/bootstrap');
const { initSocket } = require('./socket');
const queues = require('./queues');
const { registerAll: registerJobProcessors } = require('./workers/processors');
const { closeRedis } = require('./config/redis');
const { initSentry } = require('./utils/sentry');
const logger = require('./utils/logger');

const port = Number(process.env.PORT || 5000);
let server;

function validateProductionConfig() {
  if (process.env.NODE_ENV !== 'production') return;
  getJwtSecret();
  if (!String(process.env.CORS_ORIGINS || '').trim()) {
    throw new Error('CORS_ORIGINS is required in production. Add the deployed client and admin origins.');
  }
}

async function start() {
  try {
    validateProductionConfig();
    initSentry();
    await connectDB();
    await bootstrap();
    server = http.createServer(app);
    const socketServer = initSocket(server);
    // Controllers that emit chat, tracking, and review events read the live
    // Socket.IO instance from Express. Attach it before accepting requests.
    app.set('io', socketServer);
    // Background jobs. Without Redis they run in this process; with Redis the
    // separate worker (npm run worker) handles them unless QUEUE_INLINE_WORKER=true.
    registerJobProcessors();
    require('./ai/platformSwitch').startRefresher();
    require('./payments/service').startPaymentSweeper();
    require('./services/autoDispatch').startAutoDispatchSweeper();
    if (queues.queueMode() === 'redis' && String(process.env.QUEUE_INLINE_WORKER).toLowerCase() === 'true') queues.startWorkers();
    logger.info({ queue: queues.queueMode() }, 'job queue ready');
    if (queues.queueMode() === 'memory' || String(process.env.QUEUE_INLINE_WORKER).toLowerCase() === 'true') { require('./ai/copilot/digest').startDigestScheduler(); require('./ml').startTrainingScheduler(); }
    require('./ai/rag/platformHelp').ensurePlatformHelp().catch((error) => logger.warn({ err: error.message }, 'platform help seed failed'));
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      server.once('error', onError);
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', onError);
        console.log(`Dastak API listening on http://localhost:${port}`);
        resolve();
      });
    });
  } catch (error) {
    console.error(`Dastak failed to start: ${error.message}`);
    if (String(error.message).includes('ECONNREFUSED')) {
      console.error('Start MongoDB Community Server, then run npm run dev again. MongoDB Compass alone is not a database server.');
    }
    process.exit(1);
  }
}

start();

async function shutdown(signal) {
  console.log(`${signal} received; closing Dastak connections.`);
  if (server) await new Promise((resolve) => server.close(resolve));
  await queues.closeQueues().catch(() => {});
  await closeRedis().catch(() => {});
  await mongoose.connection.close().catch(() => {});
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
