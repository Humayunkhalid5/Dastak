// Background jobs.
//
// Two drivers behind one API:
//   - redis:  BullMQ on REDIS_URL. Jobs survive restarts and are processed by
//             the separate worker process (src/workers/aiWorker.js), or inside
//             the API when QUEUE_INLINE_WORKER=true (handy on one small VM).
//   - memory: no Redis configured. Jobs run inside the API process with the
//             same retry/backoff rules. Fine for local dev; jobs are lost on restart.
//
//   const queues = require('./queues');
//   await queues.enqueue('ai', 'system.ping', { hello: 'world' }, { delayMs: 0, jobId: 'unique-id' });
const { EventEmitter } = require('events');
const { isRedisConfigured, createRedisConnection } = require('../config/redis');
const logger = require('../utils/logger');

const QUEUE_NAMES = Object.freeze({ AI: 'ai' });
const DEFAULT_JOB_OPTIONS = { attempts: 3, backoffMs: 2000 };

const processors = new Map(); // queueName -> { jobName: handler }
const events = new EventEmitter();

function queueMode() {
  return isRedisConfigured() ? 'redis' : 'memory';
}

function registerProcessors(queueName, handlers) {
  processors.set(queueName, { ...(processors.get(queueName) || {}), ...handlers });
  if (queueMode() === 'memory') memory.drain(queueName);
}

async function runHandler(queueName, job) {
  const handler = processors.get(queueName)?.[job.name];
  if (!handler) throw new Error(`No processor registered for ${queueName}/${job.name}`);
  return handler(job);
}

// ---------------------------------------------------------------- memory driver
const memory = {
  jobs: new Map(), // id -> job
  pending: [],     // jobs waiting for a processor to be registered
  timers: new Set(),
  seq: 0,
  closed: false,

  add(queueName, name, data, opts) {
    const id = opts.jobId || `mem-${Date.now()}-${++this.seq}`;
    const existing = this.jobs.get(id);
    if (existing && !['completed', 'failed'].includes(existing.state)) { existing.data = data; return existing; } // dedupe, newest data wins
    const job = { id, queueName, name, data, opts, attemptsMade: 0, state: 'delayed', result: undefined, failedReason: null };
    this.jobs.set(id, job);
    this.schedule(job, opts.delayMs || 0);
    return job;
  },

  schedule(job, delayMs) {
    if (this.closed) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.run(job);
    }, delayMs);
    timer.unref?.();
    this.timers.add(timer);
  },

  async run(job) {
    if (!processors.get(job.queueName)?.[job.name]) {
      job.state = 'waiting';
      this.pending.push(job);
      return;
    }
    job.state = 'active';
    try {
      job.result = await runHandler(job.queueName, job);
      job.state = 'completed';
      events.emit('completed', job);
    } catch (error) {
      job.attemptsMade += 1;
      job.failedReason = error.message;
      if (job.attemptsMade < job.opts.attempts) {
        job.state = 'delayed';
        this.schedule(job, job.opts.backoffMs * 2 ** (job.attemptsMade - 1));
      } else {
        job.state = 'failed';
        logger.error({ queue: job.queueName, job: job.name, jobId: job.id, err: error.message }, 'job failed');
        events.emit('failed', job, error);
      }
    }
  },

  drain(queueName) {
    const ready = this.pending.filter((job) => job.queueName === queueName);
    this.pending = this.pending.filter((job) => job.queueName !== queueName);
    ready.forEach((job) => this.schedule(job, 0));
  },

  counts(queueName) {
    const counts = { waiting: 0, delayed: 0, active: 0, completed: 0, failed: 0 };
    this.jobs.forEach((job) => { if (job.queueName === queueName) counts[job.state] += 1; });
    return counts;
  },

  close() {
    this.closed = true;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
  },

  reset() {
    this.close();
    this.jobs.clear();
    this.pending = [];
    this.closed = false;
  },
};

// ----------------------------------------------------------------- redis driver
const bull = { queues: new Map(), workers: [] };

function bullQueue(queueName) {
  if (!bull.queues.has(queueName)) {
    const { Queue } = require('bullmq');
    bull.queues.set(queueName, new Queue(queueName, {
      connection: createRedisConnection({ purpose: `queue:${queueName}` }),
      prefix: process.env.QUEUE_PREFIX || 'dastak',
      defaultJobOptions: { removeOnComplete: { age: 24 * 3600, count: 1000 }, removeOnFail: { age: 7 * 24 * 3600 } },
    }));
  }
  return bull.queues.get(queueName);
}

// ----------------------------------------------------------------- public API
/** Add a job. Returns { id, mode }. */
async function enqueue(queueName, jobName, data = {}, options = {}) {
  const opts = { ...DEFAULT_JOB_OPTIONS, ...options };
  if (queueMode() === 'memory') {
    const job = memory.add(queueName, jobName, data, opts);
    return { id: job.id, mode: 'memory' };
  }
  const queue = bullQueue(queueName);
  if (opts.jobId) {
    // BullMQ ignores an add() whose jobId already exists, including finished
    // jobs kept for history. Replace finished ones; refresh waiting ones.
    const existing = await queue.getJob(opts.jobId);
    if (existing) {
      const state = await existing.getState();
      if (state === 'completed' || state === 'failed') await existing.remove().catch(() => {});
      else {
        await existing.updateData(data).catch(() => {});
        return { id: existing.id, mode: 'redis', deduped: true };
      }
    }
  }
  const job = await queue.add(jobName, data, {
    jobId: opts.jobId,
    delay: opts.delayMs || 0,
    attempts: opts.attempts,
    backoff: { type: 'exponential', delay: opts.backoffMs },
  });
  return { id: job.id, mode: 'redis' };
}

/**
 * Start processing. In memory mode processors run in this process as soon as
 * they are registered. In redis mode this starts BullMQ workers here.
 */
function startWorkers(queueNames = Object.values(QUEUE_NAMES), { concurrency = Number(process.env.QUEUE_CONCURRENCY || 5) } = {}) {
  if (queueMode() === 'memory') return [];
  const { Worker } = require('bullmq');
  const started = queueNames.map((queueName) => {
    const worker = new Worker(queueName, (job) => runHandler(queueName, job), {
      connection: createRedisConnection({ purpose: `worker:${queueName}` }),
      prefix: process.env.QUEUE_PREFIX || 'dastak',
      concurrency,
    });
    worker.on('completed', (job) => events.emit('completed', job));
    worker.on('failed', (job, error) => {
      logger.error({ queue: queueName, job: job?.name, jobId: job?.id, attempt: job?.attemptsMade, err: error.message }, 'job failed');
      events.emit('failed', job, error);
    });
    return worker;
  });
  bull.workers.push(...started);
  return started;
}

/** Job counts per queue, for /api/health and the admin console. */
async function queueStats(queueNames = Object.values(QUEUE_NAMES)) {
  const stats = {};
  for (const queueName of queueNames) {
    stats[queueName] = queueMode() === 'memory'
      ? memory.counts(queueName)
      : await bullQueue(queueName).getJobCounts('waiting', 'delayed', 'active', 'completed', 'failed');
  }
  return stats;
}

/** Resolve when job `id` completes (or reject when it finally fails). */
function waitForJob(id, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { clearTimeout(timer); events.off('completed', onDone); events.off('failed', onFail); };
    const onDone = (job) => { if (String(job.id) === String(id)) { cleanup(); resolve(job.result ?? job.returnvalue); } };
    const onFail = (job, error) => { if (String(job?.id) === String(id) && (job.state === 'failed' || job.attemptsMade >= (job.opts?.attempts || 1))) { cleanup(); reject(error); } };
    const timer = setTimeout(() => { cleanup(); reject(new Error(`Job ${id} did not finish within ${timeoutMs} ms`)); }, timeoutMs);
    events.on('completed', onDone);
    events.on('failed', onFail);
  });
}

async function closeQueues() {
  memory.close();
  await Promise.all(bull.workers.map((worker) => worker.close().catch(() => {})));
  await Promise.all([...bull.queues.values()].map((queue) => queue.close().catch(() => {})));
  bull.workers = [];
  bull.queues.clear();
}

/** Tests only. */
function resetForTests() {
  memory.reset();
  processors.clear();
}

module.exports = { QUEUE_NAMES, queueMode, registerProcessors, enqueue, startWorkers, queueStats, waitForJob, closeQueues, resetForTests, events };
