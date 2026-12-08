// Every bank / wallet alert forwarded to the payment webhook, matched or not,
// so the Super Admin can attach an unmatched alert to a booking by hand.
const mongoose = require('mongoose');

const transcriptSchema = new mongoose.Schema({
  source: { type: String, default: 'UNKNOWN', maxlength: 60 },
  sender: { type: String, default: '', maxlength: 60 },
  rawTranscript: { type: String, required: true, maxlength: 2000 },
  receivedAt: { type: Date, default: Date.now },
  amount: { type: Number, default: null },
  tid: { type: String, default: null },
  senderInfo: { type: String, default: null },
  channel: { type: String, default: 'UNKNOWN' },
  isCredit: { type: Boolean, default: false },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', default: null, index: true },
  status: { type: String, enum: ['matched', 'unmatched', 'ignored'], default: 'unmatched', index: true },
}, { timestamps: true });

transcriptSchema.index({ createdAt: -1 });

module.exports = mongoose.models.PaymentTranscript || mongoose.model('PaymentTranscript', transcriptSchema);
