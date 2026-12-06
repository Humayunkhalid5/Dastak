const mongoose = require('mongoose');

// A trained predictive model (Phase 6): parameters, offline metrics and the
// data it was trained on. The newest active row per name is the one used.
const mlModelSchema = new mongoose.Schema({
  name: { type: String, required: true, index: true }, // eta | duration
  version: { type: String, required: true },
  params: { type: mongoose.Schema.Types.Mixed, default: {} },
  metrics: { type: mongoose.Schema.Types.Mixed, default: {} },
  sampleSize: { type: Number, default: 0 },
  trainedAt: { type: Date, default: Date.now },
  active: { type: Boolean, default: true },
}, { timestamps: true });

mlModelSchema.index({ name: 1, active: 1, trainedAt: -1 });

module.exports = mongoose.models.MlModel || mongoose.model('MlModel', mlModelSchema);
