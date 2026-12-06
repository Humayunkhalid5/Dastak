const mongoose = require('mongoose');

// One row per model call. Free tiers cost nothing, but tokens and the
// equivalent paid price are recorded so quotas, plans and the pilot report
// have real numbers.
const aiUsageSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', index: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking' },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  feature: { type: String, required: true, trim: true }, // chat_reply, copilot, summary, eval, ...
  provider: { type: String, required: true },
  model: { type: String, required: true },
  inputTokens: { type: Number, default: 0, min: 0 },
  outputTokens: { type: Number, default: 0, min: 0 },
  costUsd: { type: Number, default: 0, min: 0 },              // what we actually pay (0 on free tiers)
  equivalentCostUsd: { type: Number, default: 0, min: 0 },    // what it would cost on the paid tier
  latencyMs: { type: Number, default: 0 },
  status: { type: String, enum: ['ok', 'rate_limited', 'error', 'blocked'], default: 'ok' },
  jobId: { type: String },
  requestId: { type: String },
  promptVersion: { type: String },
}, { timestamps: { createdAt: true, updatedAt: false } });

aiUsageSchema.index({ company: 1, createdAt: -1 });
aiUsageSchema.index({ feature: 1, createdAt: -1 });
// Retention (Phase 5.8): usage rows expire after AI_USAGE_RETENTION_DAYS (default 400).
// Changing the number later needs a collMod or dropping this index once.
const retentionDays = Number.parseInt(process.env.AI_USAGE_RETENTION_DAYS, 10) || 400;
aiUsageSchema.index({ createdAt: 1 }, { expireAfterSeconds: retentionDays * 86400, name: 'retention_ttl' });

module.exports = mongoose.models.AiUsage || mongoose.model('AiUsage', aiUsageSchema);
