// `npm --prefix server run queue:ping`
// Enqueues a `system.ping` job and waits for a worker to process it.
// Memory mode: processed in this process. Redis mode: needs `npm run worker`
// (or `npm run dev`, which starts it when REDIS_URL is set).
require('dotenv').config();
const queues = require('../queues');
const { registerAll } = require('../workers/processors');
const { createRedisConnection, closeRedis } = require('../config/redis');

async function main() {
  const mode = queues.queueMode();
  if (mode === 'memory') registerAll();
  const { id } = await queues.enqueue(queues.QUEUE_NAMES.AI, 'system.ping', { from: 'queue:ping', at: Date.now() });
  console.log(`Enqueued job ${id} (${mode} mode); waiting for a worker...`);

  let result;
  if (mode === 'memory') {
    result = await queues.waitForJob(id, 10_000);
  } else {
    const { Queue, QueueEvents } = require('bullmq');
    const connection = createRedisConnection({ purpose: 'queue-ping' });
    const prefix = process.env.QUEUE_PREFIX || 'dastak';
    const queueEvents = new QueueEvents(queues.QUEUE_NAMES.AI, { connection, prefix });
    const job = await new Queue(queues.QUEUE_NAMES.AI, { connection, prefix }).getJob(id);
    result = await job.waitUntilFinished(queueEvents, 30_000);
    await queueEvents.close();
  }
  console.log('Worker replied:', result);
}

main()
  .then(async () => { await queues.closeQueues(); await closeRedis(); process.exit(0); })
  .catch(async (error) => { console.error(`Queue ping failed: ${error.message}`); await queues.closeQueues(); await closeRedis(); process.exit(1); });
