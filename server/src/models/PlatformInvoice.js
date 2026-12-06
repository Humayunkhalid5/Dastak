const mongoose = require('mongoose');

// What Dastak bills a business for its plan (Phase 5.4). One invoice per
// business per month. Payments are recorded by the Super Admin by hand (bank
// transfer, JazzCash, Easypaisa, cash): no card details are ever stored.
const platformInvoiceSchema = new mongoose.Schema({
  number: { type: String, required: true, unique: true },            // DST-INV-2026-12-0001
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  period: { type: String, required: true, match: /^\d{4}-\d{2}$/ },  // billing month, YYYY-MM
  companyName: { type: String, required: true },
  companyEmail: { type: String, default: '' },
  planTier: { type: String, enum: ['free', 'pro', 'business'], required: true },
  planLabel: { type: String, required: true },
  lines: [{
    description: { type: String, required: true },
    quantity: { type: Number, default: 1, min: 0 },
    unitPricePKR: { type: Number, default: 0, min: 0 },
    amountPKR: { type: Number, default: 0, min: 0 },
  }],
  usage: {
    aiReplies: { type: Number, default: 0 },
    aiReplyLimit: { type: Number, default: 0 },
    modelCalls: { type: Number, default: 0 },
    tokens: { type: Number, default: 0 },
  },
  totalPKR: { type: Number, required: true, min: 0 },
  status: { type: String, enum: ['due', 'paid', 'void'], default: 'due', index: true },
  dueAt: { type: Date, required: true },
  paidAt: { type: Date, default: null },
  payment: {
    method: { type: String, enum: ['bank', 'jazzcash', 'easypaisa', 'cash', 'other', ''], default: '' },
    reference: { type: String, default: '', maxlength: 120 },
    recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
  voidReason: { type: String, default: '', maxlength: 300 },
}, { timestamps: true });

platformInvoiceSchema.index({ company: 1, period: 1 }, { unique: true });
platformInvoiceSchema.index({ period: 1, status: 1 });

module.exports = mongoose.models.PlatformInvoice || mongoose.model('PlatformInvoice', platformInvoiceSchema);
