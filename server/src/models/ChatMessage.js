const mongoose = require('mongoose');

const chatMessageSchema = new mongoose.Schema({
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, index: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  sender: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // ai = written by the AI assistant for the company; system = automatic
  // notices (away message, handoff notice). Both count as the company side.
  senderRole: { type: String, enum: ['customer', 'company', 'ai', 'system'], required: true },
  // Text is optional when the message carries a picture or a voice note.
  text: { type: String, default: '', trim: true, maxlength: 2000 },
  attachment: {
    kind: { type: String, enum: ['image', 'audio'] },
    url: String, // stored file URL, or a data URL when STORAGE_DRIVER=inline
    mimeType: String,
    size: Number,
    durationSeconds: Number,
  },
  // A custom offer from the business (see models/CustomOffer.js).
  offer: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomOffer', default: undefined },
  readAt: { type: Date, default: null },
  // Where the message came from / goes to. WhatsApp messages carry Meta's
  // message id so retried webhooks are not stored twice.
  channel: { type: String, enum: ['web', 'whatsapp'], default: 'web' },
  externalId: { type: String, default: undefined },
  delivery: { status: { type: String, enum: ['sent', 'failed', 'skipped'] }, error: String, at: Date },
  // Guardrail flags on a customer message (pii_card, injection_attempt, abuse...): Super Admin safety queue.
  flags: { type: [String], default: undefined },
  // Visible to the company and Super Admin only; stripped for customers.
  aiMeta: {
    kind: { type: String }, // reply | away | holding | handoff
    model: String,
    provider: String,
    promptVersion: String,
    confidence: { type: String, enum: ['high', 'medium', 'low'] },
    toolCalls: [{ _id: false, name: String, ok: Boolean, ms: Number }],
    sources: [{ _id: false, type: { type: String }, id: String, title: String }],
    guardrail: { passed: Boolean, flags: [String] },
    usage: { type: mongoose.Schema.Types.ObjectId, ref: 'AiUsage' },
    latencyMs: Number,
  },
  // A booking the AI prepared from the chat; the customer confirms it in the
  // normal booking flow (Phase 4). Visible to both sides.
  bookingDraft: {
    service: { type: mongoose.Schema.Types.ObjectId, ref: 'Service' },
    serviceName: String,
    pricePKR: Number,
    quantity: Number,
    preferredTime: String,
    notes: String,
  },
  feedback: {
    rating: { type: String, enum: ['up', 'down'] },
    reason: { type: String, maxlength: 300 },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    at: Date,
  },
}, { timestamps: true });

chatMessageSchema.index({ booking: 1, createdAt: -1 });
chatMessageSchema.index({ company: 1, senderRole: 1, createdAt: -1 });
chatMessageSchema.index({ externalId: 1 }, { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } });

// WhatsApp outbound: every new company-side message on a WhatsApp chat is sent
// to the customer's phone. Loaded lazily to avoid a require cycle.
chatMessageSchema.pre('save', function markNew(next) { this.$locals.wasNew = this.isNew; next(); });
chatMessageSchema.post('save', function deliverOutbound(doc) {
  if (!doc.$locals.wasNew || doc.senderRole === 'customer') return;
  require('../channels/whatsapp').deliver(doc).catch(() => {});
});

/** Which roles count as "the other side" (unread) for a viewer. */
chatMessageSchema.statics.unreadRolesFor = (viewerRole) => (viewerRole === 'customer' ? ['company', 'ai', 'system'] : ['customer']);
chatMessageSchema.statics.COMPANY_SIDE = ['company', 'ai', 'system'];

module.exports = mongoose.models.ChatMessage || mongoose.model('ChatMessage', chatMessageSchema);
