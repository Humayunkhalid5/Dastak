const mongoose = require('mongoose');

// A link that lets someone join a company team (Phase 5.6). Only a SHA-256
// hash of the token is stored; the link itself is shown once to the inviter.
const teamInviteSchema = new mongoose.Schema({
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true, index: true },
  email: { type: String, required: true, lowercase: true, trim: true },
  name: { type: String, default: '', trim: true, maxlength: 100 },
  teamRole: { type: String, enum: ['manager', 'agent'], default: 'agent' },
  tokenHash: { type: String, required: true, unique: true },
  invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  status: { type: String, enum: ['pending', 'accepted', 'revoked'], default: 'pending', index: true },
  expiresAt: { type: Date, required: true },
  acceptedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

// Old invites clean themselves up 30 days after they expire.
teamInviteSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 30 * 86400 });

module.exports = mongoose.models.TeamInvite || mongoose.model('TeamInvite', teamInviteSchema);
