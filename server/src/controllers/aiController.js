// Company-side AI assistant settings, status, usage and sandbox.
const { z } = require('zod');
const Company = require('../models/Company');
const { planFor } = require('../config/plans');
const platformSwitch = require('../ai/platformSwitch');
const AuditEvent = require('../models/AuditEvent');
const AiUsage = require('../models/AiUsage');
const ChatMessage = require('../models/ChatMessage');
const AiConversationState = require('../models/AiConversationState');
const { aiStatus } = require('../ai/config');
const { resolveAvailability, describeOpening } = require('../ai/chatAgent/availability');
const presence = require('../realtime/presence');
const { emitTo } = require('../realtime/emit');
const { monthlyUsage } = require('../ai/usage/quota');

const time = z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$|^24:00$/, 'Use HH:MM');
const shortText = (max) => z.string().trim().max(max);

const settingsSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['off', 'when_unavailable', 'after_hours', 'ai_first']),
  graceSeconds: z.number().int().min(10).max(600),
  takeoverMinutes: z.number().int().min(5).max(1440),
  maxAiTurnsPerDay: z.number().int().min(1).max(100),
  manualStatus: z.enum(['auto', 'online', 'busy', 'away']),
  timezone: z.string().trim().min(1).max(60).refine((zone) => {
    try { new Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
  }, 'Unknown time zone'),
  businessHours: z.array(z.object({ day: z.number().int().min(0).max(6), open: time.optional().default('09:00'), close: time.optional().default('18:00'), closed: z.boolean().optional().default(false) })).max(7),
  holidays: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: shortText(80).optional().default('') })).max(60),
  tone: z.enum(['friendly', 'formal']),
  languages: z.array(z.enum(['en', 'ur', 'roman-ur'])).min(1),
  greeting: shortText(300),
  signature: shortText(120),
  awayMessage: shortText(500),
  permissions: z.object({
    sharePrices: z.boolean(), shareStock: z.boolean(), stockAsBands: z.boolean(), shareBookingStatus: z.boolean(), createBookingDrafts: z.boolean(),
  }).partial(),
  handoffTopics: z.array(shortText(60)).max(30),
  answerWhilePending: z.boolean(),
  digest: z.object({ enabled: z.boolean(), email: z.boolean(), hour: z.number().int().min(0).max(23) }).partial(),
  autoDispatch: z.object({ enabled: z.boolean(), waitMinutes: z.number().int().min(2).max(240) }).partial(),
  consent: z.boolean(),
}).partial().strict();

function settingsView(company) {
  const settings = company.aiSettings?.toObject ? company.aiSettings.toObject() : { ...(company.aiSettings || {}) };
  delete settings.updatedBy;
  return settings;
}

async function statusView(company) {
  const now = new Date();
  const availability = resolveAvailability(company, now, { onlineCount: await presence.onlineCount(company._id) });
  return {
    manualStatus: company.aiSettings?.manualStatus || 'auto',
    available: availability.available,
    reason: availability.reason,
    openNow: availability.openNow,
    nextOpening: describeOpening(availability.nextOpenAt, company.aiSettings || {}, now) || null,
    onlineCount: availability.onlineCount,
  };
}

exports.getSettings = async (req, res) => {
  const company = await Company.findById(req.company._id).select('name aiSettings plan');
  const [usage, status] = await Promise.all([monthlyUsage(company._id, company), statusView(company)]);
  const plan = planFor(company);
  return res.json({ settings: settingsView(company), platform: { ...aiStatus(), paused: platformSwitch.isPaused() }, usage, status, plan, suspended: Boolean(company.plan?.aiSuspended) });
};

exports.updateSettings = async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'settings'}: ${issue.message}`).join('; ') });
  const { consent, permissions, digest, autoDispatch, ...rest } = parsed.data;
  const company = await Company.findById(req.company._id).select('name aiSettings');
  const before = settingsView(company);
  if (rest.enabled && !company.aiSettings?.consentAt && !consent) {
    return res.status(400).json({ message: 'Please accept the AI assistant terms (consent) before turning it on.' });
  }
  Object.entries(rest).forEach(([key, value]) => company.set(`aiSettings.${key}`, value));
  if (digest) Object.entries(digest).forEach(([key, value]) => company.set(`aiSettings.digest.${key}`, value));
  if (autoDispatch) Object.entries(autoDispatch).forEach(([key, value]) => company.set(`aiSettings.autoDispatch.${key}`, value));
  if (permissions) Object.entries(permissions).forEach(([key, value]) => company.set(`aiSettings.permissions.${key}`, value));
  if (consent && !company.aiSettings?.consentAt) company.set('aiSettings.consentAt', new Date());
  company.set('aiSettings.updatedBy', req.user._id);
  await company.save();
  const changed = Object.keys(parsed.data);
  await AuditEvent.create({
    actor: req.user._id, action: 'ai.settings.update', targetType: 'Company', targetId: company._id,
    reason: 'Company updated AI assistant settings', metadata: { changed, enabledBefore: Boolean(before.enabled), enabledAfter: Boolean(company.aiSettings.enabled) }, requestId: req.requestId,
  });
  emitTo(`company:${company._id}`, 'workspace:updated', { type: 'ai-settings', companyId: String(company._id) });
  // Turning the assistant on: index the profile and catalogue so it can answer about delivery, areas and items.
  if (!before.enabled && company.aiSettings.enabled) require('../ai/rag/indexer').scheduleCompanySync(company._id);
  return res.json({ settings: settingsView(company), status: await statusView(company) });
};

exports.updateStatus = async (req, res) => {
  const manualStatus = req.body?.manualStatus;
  if (!['auto', 'online', 'busy', 'away'].includes(manualStatus)) return res.status(400).json({ message: 'manualStatus must be auto, online, busy or away' });
  const company = await Company.findByIdAndUpdate(req.company._id, { $set: { 'aiSettings.manualStatus': manualStatus } }, { new: true }).select('name aiSettings');
  const status = await statusView(company);
  emitTo(`company:${company._id}`, 'presence:update', { companyId: String(company._id), online: status.onlineCount, manualStatus });
  return res.json({ status });
};

exports.getStatus = async (req, res) => {
  const company = await Company.findById(req.company._id).select('name aiSettings');
  return res.json({ status: await statusView(company) });
};

exports.analytics = async (req, res) => {
  const days = Math.min(90, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 86400000);
  const companyId = req.company._id;
  const [aiMessages, awayMessages, handoffs, feedback, usage] = await Promise.all([
    ChatMessage.countDocuments({ company: companyId, senderRole: 'ai', createdAt: { $gte: since } }),
    ChatMessage.countDocuments({ company: companyId, senderRole: 'system', 'aiMeta.kind': 'away', createdAt: { $gte: since } }),
    AiConversationState.countDocuments({ company: companyId, 'handoff.at': { $gte: since } }),
    ChatMessage.aggregate([
      { $match: { company: companyId, senderRole: 'ai', 'feedback.rating': { $in: ['up', 'down'] }, createdAt: { $gte: since } } },
      { $group: { _id: '$feedback.rating', count: { $sum: 1 } } },
    ]),
    AiUsage.aggregate([
      { $match: { company: companyId, createdAt: { $gte: since } } },
      { $group: { _id: '$feature', calls: { $sum: 1 }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' }, equivalentCostUsd: { $sum: '$equivalentCostUsd' } } },
    ]),
  ]);
  const ratings = Object.fromEntries(feedback.map((row) => [row._id, row.count]));
  return res.json({ days, aiMessages, awayMessages, handoffs, feedback: { up: ratings.up || 0, down: ratings.down || 0 }, usage });
};
