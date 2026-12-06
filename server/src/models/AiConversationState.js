const mongoose = require('mongoose');

// One per conversation (booking chat): who is answering right now.
// Transitions live in ai/chatAgent/handoff.js (pure, unit-tested).
const aiConversationStateSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  mode: { type: String, enum: ['idle', 'ai', 'human', 'handoff_pending', 'paused'], default: 'idle' },
  lastCustomerMessageAt: Date,
  lastHumanMessageAt: Date,
  lastAiMessageAt: Date,
  humanActiveUntil: Date,
  awaySentAt: Date,
  aiTurnsToday: { type: Number, default: 0 },
  aiTurnsResetAt: Date,
  handoff: {
    reason: String,
    summary: String,
    urgency: { type: String, enum: ['low', 'normal', 'high'] },
    at: Date,
    resolvedAt: Date,
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  pausedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  pausedAt: Date,
  summary: { text: String, updatedAt: Date, messageCount: Number },
  language: String,
}, { timestamps: true });

aiConversationStateSchema.index({ company: 1, mode: 1, updatedAt: -1 });

module.exports = mongoose.models.AiConversationState || mongoose.model('AiConversationState', aiConversationStateSchema);
