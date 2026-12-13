// Company teams (Phase 5.6): owner / manager / agent, invite links, on-duty
// status and chat assignment. Seats are limited by the company's plan.
const { normalizeEmail, personNameProblem, cleanName } = require('../utils/credentials');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { z } = require('zod');
const User = require('../models/User');
const Booking = require('../models/Booking');
const TeamInvite = require('../models/TeamInvite');
const AuditEvent = require('../models/AuditEvent');
const { planFor } = require('../config/plans');
const { hashPassword } = require('../utils/passwords');
const { sendEmail, escapeHtml, brandEmail } = require('../utils/mailer');
const { broadcastBooking } = require('../socket');

const INVITE_DAYS = 7;
const hash = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const clientOrigin = () => String(process.env.CLIENT_ORIGIN || process.env.CORS_ORIGINS || 'http://localhost:5173').split(',')[0].trim().replace(/\/$/, '');
const roleOf = (user, company) => (String(company.owner) === String(user._id) ? 'owner' : user.teamRole || 'agent');
const message = (error) => error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ');

/** Middleware: only the owner (and managers, if allowed) may continue. */
function requireTeamRole(...roles) {
  return (req, res, next) => {
    const role = roleOf(req.user, req.company);
    if (!roles.includes(role)) return res.status(403).json({ message: 'Ask the business owner or a manager to do this', code: 'team_role' });
    req.teamRole = role;
    return next();
  };
}

async function seatsUsed(companyId) {
  const [members, invites] = await Promise.all([
    User.countDocuments({ company: companyId, role: 'company', status: 'active' }),
    TeamInvite.countDocuments({ company: companyId, status: 'pending', expiresAt: { $gt: new Date() } }),
  ]);
  return members + invites;
}

const memberView = (user, company) => ({
  _id: user._id, name: user.name, email: user.email, phone: user.phone, avatar: user.avatar,
  teamRole: roleOf(user, company), onDuty: user.onDuty !== false, status: user.status, lastLoginAt: user.lastLoginAt,
});

exports.list = async (req, res) => {
  const company = req.company;
  const [members, invites, assigned] = await Promise.all([
    User.find({ company: company._id, role: 'company' }).sort({ createdAt: 1 }).lean(),
    TeamInvite.find({ company: company._id, status: 'pending', expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).lean(),
    Booking.aggregate([{ $match: { company: company._id, chatAssignee: { $ne: null }, status: { $nin: ['Completed', 'Cancelled'] } } }, { $group: { _id: '$chatAssignee', count: { $sum: 1 } } }]),
  ]);
  const load = new Map(assigned.map((row) => [String(row._id), row.count]));
  const plan = planFor(company);
  return res.json({
    me: { _id: req.user._id, teamRole: roleOf(req.user, company) },
    members: members.map((user) => ({ ...memberView(user, company), openChats: load.get(String(user._id)) || 0 })),
    invites: invites.map((invite) => ({ _id: invite._id, email: invite.email, name: invite.name, teamRole: invite.teamRole, expiresAt: invite.expiresAt })),
    seats: { used: members.filter((user) => user.status === 'active').length + invites.length, limit: plan.staffSeats, plan: plan.label },
  });
};

const inviteSchema = z.object({
  email: z.string().refine((value) => Boolean(normalizeEmail(value)), 'Enter a valid email address').transform((value) => normalizeEmail(value)),
  name: z.string().trim().max(100).superRefine((value, ctx) => {
    const problem = value ? personNameProblem(value) : null;
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }).optional().default(''),
  teamRole: z.enum(['manager', 'agent']).default('agent'),
});

exports.createInvite = async (req, res) => {
  const parsed = inviteSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: message(parsed.error) });
  const company = req.company;
  if (parsed.data.teamRole === 'manager' && req.teamRole !== 'owner') return res.status(403).json({ message: 'Only the owner can invite managers' });
  const limit = planFor(company).staffSeats;
  if (await seatsUsed(company._id) >= limit) return res.status(400).json({ message: `Your plan includes ${limit} team seats. Remove someone or upgrade your plan.`, code: 'plan_limit' });
  if (await User.exists({ email: parsed.data.email })) return res.status(409).json({ message: 'This email already has a Dastak account. Use a different email for the team member.' });
  await TeamInvite.updateMany({ company: company._id, email: parsed.data.email, status: 'pending' }, { $set: { status: 'revoked' } });
  const token = crypto.randomBytes(24).toString('base64url');
  const invite = await TeamInvite.create({ ...parsed.data, company: company._id, tokenHash: hash(token), invitedBy: req.user._id, expiresAt: new Date(Date.now() + INVITE_DAYS * 86400000) });
  const link = `${clientOrigin()}/join/${token}`;
  const email = await sendEmail({
    to: invite.email,
    subject: `${req.user.name} invited you to ${company.name} on Dastak`,
    html: brandEmail(`<h1 style="font-size:22px;margin:0 0 12px;color:#1F365D">Join ${escapeHtml(company.name)} on Dastak</h1><p>You have been invited as ${invite.teamRole === 'manager' ? 'a manager' : 'a team member'}. The link works for ${INVITE_DAYS} days.</p><p><a href="${link}" style="display:inline-block;background:#005A9C;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Accept invite</a></p>`),
  }).catch(() => ({ delivered: false }));
  await AuditEvent.create({ actor: req.user._id, action: 'team.invite', targetType: 'TeamInvite', targetId: invite._id, reason: `${invite.teamRole} ${invite.email}`, requestId: req.requestId });
  // The link is returned once so the owner can also share it on WhatsApp.
  return res.status(201).json({ invite: { _id: invite._id, email: invite.email, teamRole: invite.teamRole, expiresAt: invite.expiresAt }, link, emailed: Boolean(email?.delivered) });
};

exports.revokeInvite = async (req, res) => {
  const invite = await TeamInvite.findOneAndUpdate({ _id: req.params.id, company: req.company._id, status: 'pending' }, { $set: { status: 'revoked' } }, { new: true });
  if (!invite) return res.status(404).json({ message: 'Invite not found' });
  return res.status(204).end();
};

async function pendingInvite(token) {
  const invite = await TeamInvite.findOne({ tokenHash: hash(token), status: 'pending', expiresAt: { $gt: new Date() } }).populate('company', 'name logo approvalStatus owner');
  return invite?.company ? invite : null;
}

/** Public: what the join page shows. */
exports.viewInvite = async (req, res) => {
  const invite = await pendingInvite(req.params.token);
  if (!invite) return res.status(404).json({ message: 'This invite link is invalid or has expired. Ask for a new one.' });
  return res.json({ invite: { email: invite.email, name: invite.name, teamRole: invite.teamRole, companyName: invite.company.name, companyLogo: invite.company.logo || '' } });
};

const acceptSchema = z.object({
  name: z.string().superRefine((value, ctx) => {
    const problem = personNameProblem(value);
    if (problem) ctx.addIssue({ code: 'custom', message: problem });
  }).transform(cleanName),
  password: z.string().max(200),
});

/** Public: create the team member account and sign them in. */
exports.acceptInvite = async (req, res) => {
  const parsed = acceptSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: message(parsed.error) });
  const invite = await pendingInvite(req.params.token);
  if (!invite) return res.status(404).json({ message: 'This invite link is invalid or has expired. Ask for a new one.' });
  const weak = require('../utils/credentials').signupPasswordProblem(parsed.data.password);
  if (weak) return res.status(400).json({ message: weak });
  if (await User.exists({ email: invite.email })) return res.status(409).json({ message: 'An account with this email already exists' });
  const claimed = await TeamInvite.findOneAndUpdate({ _id: invite._id, status: 'pending' }, { $set: { status: 'accepted' } }, { new: true });
  if (!claimed) return res.status(409).json({ message: 'This invite was already used' });
  const user = await User.create({ name: parsed.data.name, email: invite.email, password: await hashPassword(parsed.data.password), role: 'company', company: invite.company._id, teamRole: invite.teamRole, lastLoginAt: new Date() });
  claimed.acceptedBy = user._id;
  await claimed.save();
  const auth = require('./authController');
  const full = await User.findById(user._id).populate('company');
  const token = auth.issueSession(res, full);
  return res.status(201).json({ token, user: auth.publicUser(full) });
};

const memberSchema = z.object({ teamRole: z.enum(['manager', 'agent']).optional(), onDuty: z.boolean().optional(), active: z.boolean().optional() }).strict();

exports.updateMember = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Team member not found' });
  const parsed = memberSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: message(parsed.error) });
  const user = await User.findOne({ _id: req.params.id, company: req.company._id, role: 'company' });
  if (!user) return res.status(404).json({ message: 'Team member not found' });
  const targetRole = roleOf(user, req.company);
  if (targetRole === 'owner') return res.status(400).json({ message: 'The owner cannot be changed here' });
  if ((parsed.data.teamRole || targetRole === 'manager') && req.teamRole !== 'owner') return res.status(403).json({ message: 'Only the owner can change managers' });
  if (parsed.data.teamRole) user.teamRole = parsed.data.teamRole;
  if (parsed.data.onDuty !== undefined) user.onDuty = parsed.data.onDuty;
  if (parsed.data.active !== undefined) {
    if (parsed.data.active && user.status !== 'active' && await seatsUsed(req.company._id) >= planFor(req.company).staffSeats) return res.status(400).json({ message: 'No free seats on your plan', code: 'plan_limit' });
    user.status = parsed.data.active ? 'active' : 'suspended';
    if (!parsed.data.active) user.sessionVersion = (user.sessionVersion || 1) + 1; // signs them out everywhere
  }
  await user.save();
  if (parsed.data.active === false) await Booking.updateMany({ company: req.company._id, chatAssignee: user._id }, { $set: { chatAssignee: null } });
  await AuditEvent.create({ actor: req.user._id, action: 'team.member.update', targetType: 'User', targetId: user._id, reason: JSON.stringify(parsed.data), requestId: req.requestId });
  return res.json({ member: memberView(user, req.company) });
};

/** Any team member: go on or off duty. */
exports.setMyDuty = async (req, res) => {
  if (typeof req.body?.onDuty !== 'boolean') return res.status(400).json({ message: 'onDuty must be true or false' });
  await User.updateOne({ _id: req.user._id }, { $set: { onDuty: req.body.onDuty } });
  return res.json({ onDuty: req.body.onDuty });
};

/** Assign a chat to a team member (or null to unassign). Agents may take or release chats themselves. */
exports.assignChat = async (req, res) => {
  const booking = await Booking.findOne({ _id: req.params.bookingId, company: req.company._id });
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  const role = roleOf(req.user, req.company);
  const target = req.body?.userId || null;
  if (role === 'agent' && target && String(target) !== String(req.user._id)) return res.status(403).json({ message: 'Agents can only take chats for themselves' });
  if (target) {
    if (!mongoose.isValidObjectId(target) || !await User.exists({ _id: target, company: req.company._id, role: 'company', status: 'active' })) return res.status(400).json({ message: 'Pick an active team member' });
  }
  booking.chatAssignee = target;
  await booking.save();
  broadcastBooking(booking, 'booking:updated');
  return res.json({ bookingId: booking._id, chatAssignee: target });
};

exports.requireTeamRole = requireTeamRole;
exports.roleOf = roleOf;
