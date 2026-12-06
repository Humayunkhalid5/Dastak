// Error monitoring, off unless SENTRY_DSN is set.
//
// Works with Sentry's free Developer plan or a self-hosted GlitchTip (which
// speaks the same protocol). The SDK is not a dependency until you need it:
//   npm --prefix server install @sentry/node
const logger = require('./logger');

let sentry = null;

function initSentry() {
  const dsn = String(process.env.SENTRY_DSN || '').trim();
  if (!dsn || sentry) return sentry;
  try {
    // eslint-disable-next-line global-require
    sentry = require('@sentry/node');
    sentry.init({
      dsn,
      environment: process.env.NODE_ENV || 'development',
      tracesSampleRate: 0,
      sendDefaultPii: false,
    });
    logger.info('sentry enabled');
  } catch {
    logger.warn('SENTRY_DSN is set but @sentry/node is not installed; run `npm --prefix server install @sentry/node`');
  }
  return sentry;
}

function captureException(error, context = {}) {
  if (!sentry) return;
  sentry.withScope((scope) => {
    Object.entries(context).forEach(([key, value]) => scope.setExtra(key, value));
    sentry.captureException(error);
  });
}

module.exports = { initSentry, captureException };
