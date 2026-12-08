// Money Dastak paid out to a business from verified customer payments. Like the
// payment ledger, rows are write-once: a wrong payout is fixed with a reversing
// entry (negative amount), never by editing or deleting the original.
const mongoose = require('mongoose');

const payoutSchema = new mongoose.Schema({
  entryId: { type: String, required: true, unique: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  companyName: { type: String, default: '' },
  amount: { type: Number, required: true }, // PKR; negative only for a reversal
  method: { type: String, enum: ['easypaisa', 'jazzcash', 'bank', 'raast', 'cash', 'other'], required: true },
  reference: { type: String, default: '', maxlength: 120 }, // TID / transfer reference
  sentTo: { type: String, default: '', maxlength: 160 }, // account the money went to, as shown to the admin
  note: { type: String, default: '', maxlength: 500 },
  reverses: { type: String, default: null }, // entryId of the payout this one cancels
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  recordedByEmail: { type: String, default: '' },
}, { timestamps: { createdAt: true, updatedAt: false } });

payoutSchema.index({ createdAt: -1 });

function immutable(next) {
  const error = new Error('Payout entries are permanent; record a reversal instead');
  error.status = 403;
  next(error);
}
for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate', 'replaceOne', 'findOneAndReplace', 'deleteOne', 'deleteMany', 'findOneAndDelete']) {
  payoutSchema.pre(operation, immutable);
}
payoutSchema.pre('save', function onlyInsert(next) {
  if (!this.isNew) return immutable(next);
  return next();
});

module.exports = mongoose.models.PayoutLedger || mongoose.model('PayoutLedger', payoutSchema);
