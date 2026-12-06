// Job handlers, by queue and job name. The same handlers run in the separate
// worker process (Redis mode) and inside the API (memory mode).
//
// Phase 1 adds `chat.reply` (away message), Phase 2 turns it into the AI reply.
const { QUEUE_NAMES, registerProcessors } = require('../queues');

const aiProcessors = {
  /** Health check job: proves a job enqueued by the API reaches a worker. */
  'system.ping': async (job) => ({
    pong: true,
    jobId: String(job.id),
    received: job.data,
    processedAt: new Date().toISOString(),
    pid: process.pid,
  }),
  /** Customer message waited out the grace period: AI answer or away message. */
  'chat.reply': (job) => require('../ai/chatAgent').processReplyJob(job),
  /** Re-index a company's profile and catalogue for the knowledge base. */
  'knowledge.sync': (job) => require('../ai/rag/indexer').syncCompany(job.data.companyId),
  /** Chunk and embed one knowledge item (FAQ, policy, note, file). */
  'knowledge.ingest': (job) => require('../ai/rag/indexer').ingestItem(job.data.itemId),
  /** Owner's daily digest (notification + optional email). */
  'ai.digest': (job) => require('../ai/copilot/digest').sendDigest(job.data.companyId),
};

function registerAll() {
  registerProcessors(QUEUE_NAMES.AI, aiProcessors);
}

module.exports = { registerAll, aiProcessors };
