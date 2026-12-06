const mongoose = require('mongoose');

// What a company manages in its knowledge base (FAQ, policy, note, file).
const aiKnowledgeItemSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
  scope: { type: String, enum: ['company', 'platform'], default: 'company' },
  type: { type: String, enum: ['faq', 'policy', 'file', 'note'], required: true },
  title: { type: String, trim: true, maxlength: 200, default: '' },
  question: { type: String, trim: true, maxlength: 500, default: '' },
  answer: { type: String, trim: true, maxlength: 4000, default: '' },
  body: { type: String, trim: true, maxlength: 20000, default: '' },
  policyKind: { type: String, enum: ['', 'delivery', 'cancellation', 'warranty', 'payment', 'returns', 'other'], default: '' },
  file: {
    name: String,
    mimeType: String,
    size: Number,
    text: { type: String, select: false }, // extracted text (raw file is not kept)
  },
  origin: { type: String, enum: ['manual', 'correction', 'suggested', 'gap'], default: 'manual' },
  status: { type: String, enum: ['pending', 'processing', 'ready', 'failed'], default: 'pending', index: true },
  error: { type: String, default: '' },
  chunkCount: { type: Number, default: 0 },
  syncedAt: Date,
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

aiKnowledgeItemSchema.index({ company: 1, type: 1, updatedAt: -1 });

module.exports = mongoose.models.AiKnowledgeItem || mongoose.model('AiKnowledgeItem', aiKnowledgeItemSchema);
