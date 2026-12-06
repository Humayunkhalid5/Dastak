// Standalone background worker: `npm --prefix server run worker`.
//
// Needs REDIS_URL (BullMQ). Without Redis the API runs jobs itself, so this
// process has nothing to do and exits. AI replies run here, outside the web
// request, so a slow model never blocks the API.
require('dotenv').config();
require('../observability/tracing').startTracing('dastak-worker');
const connectDB = require('../config/db');
const { isRedisConfigured, closeRedis } = require('../config/redis');
const queues = require('../queues');
const { registerAll } = require('./processors');
const { initSentry } = require('../utils/sentry');
const logger = require('../utils/logger').child({ service: 'dastak-worker' });

async function start() {
  if (!isRedisConfigured()) {
    logger.info('REDIS_URL is not set: jobs run inside the API process, so no separate worker is needed');
    return;
  }
  initSentry();
  await connectDB();
  registerAll();
  queues.startWorkers();
  require('../ai/platformSwitch').startRefresher();
  require('../ai/copilot/digest').startDigestScheduler();
  require('../ml').startTrainingScheduler();
  logger.info({ queues: Object.values(queues.QUEUE_NAMES) }, 'Dastak worker started');
}

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, 'worker shutting down; finishing active jobs');
  await queues.closeQueues();
  await closeRedis();
  await require('mongoose').connection.close().catch(() => {});
  process.exit(0);
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

start().catch((error) => {
  logger.fatal({ err: error.message }, 'worker failed to start');
  process.exit(1);
});
