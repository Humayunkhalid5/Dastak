const mongoose = require('mongoose');

// What retrieval searches. Rebuilt from the company profile, services and
// knowledge items; embeddings come from the local multilingual model.
const aiKnowledgeChunkSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null, index: true },
  scope: { type: String, enum: ['company', 'platform'], default: 'company' },
  sourceType: { type: String, enum: ['company', 'service', 'faq', 'policy', 'file', 'note', 'platform'], required: true },
  sourceId: { type: mongoose.Schema.Types.ObjectId },
  sourceTitle: { type: String, default: '' },
  text: { type: String, required: true, maxlength: 4000 },
  hash: { type: String, index: true },
  embedding: { type: [Number], select: false },
  embeddingModel: { type: String, default: '' },
  position: { type: Number, default: 0 },
}, { timestamps: true });

aiKnowledgeChunkSchema.index({ company: 1, sourceType: 1, sourceId: 1 });
aiKnowledgeChunkSchema.index({ text: 'text', sourceTitle: 'text' }, { default_language: 'none', name: 'chunk_text' });

module.exports = mongoose.models.AiKnowledgeChunk || mongoose.model('AiKnowledgeChunk', aiKnowledgeChunkSchema);
