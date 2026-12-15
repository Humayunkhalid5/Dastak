// Super Admin payment ledger: one permanent row per verified booking payment,
// with the verbatim bank / wallet alert. Rows are write-once: every update or
// delete through Mongoose is refused, so the record cannot be edited later.
const mongoose = require('mongoose');

const ledgerSchema = new mongoose.Schema({
  entryId: { type: String, required: true, unique: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true, unique: true },
  bookingReference: { type: String, required: true, index: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  companyName: { type: String, default: '' },
  customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null, index: true },
  customerName: { type: String, required: true },
  customerContact: { type: String, default: '' },
  serviceName: { type: String, required: true },
  baseAmount: { type: Number, required: true },
  payableAmount: { type: Number, required: true },
  receivedAmount: { type: Number, required: true },
  // The business's share, fixed when the payment is verified (commission set by the Super Admin).
  commissionPercent: { type: Number, default: 0 },
  commissionAmount: { type: Number, default: 0 },
  businessShare: { type: Number, default: null }, // null on rows from before payouts: treat as baseAmount
  paymentChannel: { type: String, enum: ['RAAST', 'JAZZCASH', 'EASYPAISA', 'BANK_IBFT', 'UNKNOWN'], default: 'UNKNOWN' },
  // Stored upper-case; unique so the same bank transaction can never pay for two bookings.
  tid: { type: String, default: null },
  senderAccountInfo: { type: String, default: null },
  paymentReceivedTranscript: { type: String, default: '' },
  userProofUrl: { type: String, default: null },
  userProofTid: { type: String, default: null },
  verifiedByType: { type: String, enum: ['COMPANY', 'HUMAN_ADMIN', 'AI_AGENT'], required: true, index: true },
  verifiedBy: { type: String, required: true },
  aiConfidenceScore: { type: Number, default: null },
  aiReasoning: { type: String, default: null },
  serviceStatus: { type: String, default: 'DELIVERED' },
  verifiedAt: { type: Date, required: true },
}, { timestamps: { createdAt: true, updatedAt: false } });

ledgerSchema.index({ tid: 1 }, { unique: true, partialFilterExpression: { tid: { $type: 'string' } } });
ledgerSchema.index({ createdAt: -1 });

function immutable(next) {
  const error = new Error('Payment ledger entries are permanent and cannot be changed or deleted');
  error.status = 403;
  next(error);
}
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  ledgerSchema.pre(operation, immutable);
}
ledgerSchema.pre('save', function onlyInsert(next) {
  if (!this.isNew) return immutable(next);
  return next();
});

module.exports = mongoose.models.PaymentLedger || mongoose.model('PaymentLedger', ledgerSchema);
