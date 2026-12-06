const mongoose = require('mongoose');

// Questions the assistant could not answer from the knowledge base.
const aiKnowledgeGapSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  question: { type: String, required: true, maxlength: 500 },
  normalized: { type: String, index: true },
  count: { type: Number, default: 1 },
  lastAskedAt: Date,
  bookings: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Booking' }],
  status: { type: String, enum: ['open', 'answered', 'dismissed'], default: 'open', index: true },
  answeredItem: { type: mongoose.Schema.Types.ObjectId, ref: 'AiKnowledgeItem' },
}, { timestamps: true });

aiKnowledgeGapSchema.index({ company: 1, status: 1, count: -1 });
// Answered or dismissed questions are removed after 180 days (Phase 5.8).
aiKnowledgeGapSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 180 * 86400, partialFilterExpression: { status: { $in: ['answered', 'dismissed'] } }, name: 'closed_gap_ttl' });

module.exports = mongoose.models.AiKnowledgeGap || mongoose.model('AiKnowledgeGap', aiKnowledgeGapSchema);
