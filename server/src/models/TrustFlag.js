const mongoose = require('mongoose');

// The Super Admin's decision on a trust & quality flag (Phase 6.7). Flags are
// recomputed on every scan; this keeps what was decided so a dismissed flag
// stays dismissed, and gives labelled examples for a future model.
const trustFlagSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true }, // kind:targetType:targetId
  kind: { type: String, required: true },
  targetType: { type: String, required: true },
  targetId: { type: String, required: true },
  decision: { type: String, enum: ['dismissed', 'actioned'], required: true },
  note: { type: String, default: '', maxlength: 300 },
  decidedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
}, { timestamps: true });

module.exports = mongoose.models.TrustFlag || mongoose.model('TrustFlag', trustFlagSchema);
