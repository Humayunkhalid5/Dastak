const mongoose = require('mongoose');

// Platform-wide switches the Super Admin can flip at runtime (Phase 5.5).
// key 'ai': { paused: Boolean, reason, by, at }
const platformSettingSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  value: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

module.exports = mongoose.models.PlatformSetting || mongoose.model('PlatformSetting', platformSettingSchema);
