// Super Admin AI console (Phase 5.5): platform pause, per-company plan,
// limit and suspension, usage, safety queue, masked transcripts, queue health
// and eval results. Every change and every unmasking writes an AuditEvent.
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { z } = require('zod');
const Company = require('../models/Company');
const Booking = require('../models/Booking');
const ChatMessage = require('../models/ChatMessage');
const AiUsage = require('../models/AiUsage');
const AiConversationState = require('../models/AiConversationState');
const AuditEvent = require('../models/AuditEvent');
const PlatformSetting = require('../models/PlatformSetting');
const platformSwitch = require('../ai/platformSwitch');
const { aiStatus } = require('../ai/config');
const { plans, planFor, TIERS } = require('../config/plans');
const { maskContact } = require('../ai/guardrails');
const { queueStats, queueMode } = require('../queues');
const { broadcastPlatform } = require('../socket');

const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
const reasonOf = (body) => String(body?.reason || '').trim().slice(0, 300);

exports.overview = async (req, res) => {
  const since = monthStart();
  const [companies, usage, replies, handoffs, down, queues] = await Promise.all([
    Company.find({ approvalStatus: { $in: ['approved', 'suspended'] } }).select('name slug city approvalStatus plan whatsapp aiSettings.enabled aiSettings.mode').sort({ name: 1 }).lean(),
    AiUsage.aggregate([{ $match: { createdAt: { $gte: since } } }, { $group: { _id: '$company', calls: { $sum: 1 }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' }, equivalentCostUsd: { $sum: '$equivalentCostUsd' }, costUsd: { $sum: '$costUsd' }, rateLimited: { $sum: { $cond: [{ $eq: ['$status', 'rate_limited'] }, 1, 0] } } } }]),
    ChatMessage.aggregate([{ $match: { senderRole: 'ai', createdAt: { $gte: since } } }, { $group: { _id: '$company', count: { $sum: 1 } } }]),
    AiConversationState.aggregate([{ $match: { 'handoff.at': { $gte: since } } }, { $group: { _id: '$company', count: { $sum: 1 } } }]),
    ChatMessage.aggregate([{ $match: { senderRole: 'ai', 'feedback.rating': 'down', createdAt: { $gte: since } } }, { $group: { _id: '$company', count: { $sum: 1 } } }]),
    queueStats().catch(() => ({})),
  ]);
  const byId = (rows) => new Map(rows.map((row) => [String(row._id), row]));
  const usageMap = byId(usage);
  const replyMap = byId(replies);
  const handoffMap = byId(handoffs);
  const downMap = byId(down);
  const rows = companies.map((company) => {
    const plan = planFor(company);
    const u = usageMap.get(String(company._id)) || {};
    const aiReplies = replyMap.get(String(company._id))?.count || 0;
    return {
      _id: company._id, name: company.name, slug: company.slug, city: company.city, approvalStatus: company.approvalStatus,
      tier: plan.tier, planLabel: plan.label, aiReplyLimit: plan.aiReplies, customLimit: company.plan?.aiReplyLimit ?? null,
      aiSuspended: Boolean(company.plan?.aiSuspended), aiSuspendedReason: company.plan?.aiSuspendedReason || '',
      whatsappPhoneNumberId: company.whatsapp?.phoneNumberId || '', whatsappDisplayPhone: company.whatsapp?.displayPhone || '', whatsappOn: Boolean(company.whatsapp?.enabled && company.whatsapp?.phoneNumberId),
      assistantOn: Boolean(company.aiSettings?.enabled && company.aiSettings?.mode !== 'off'),
      aiReplies, handoffs: handoffMap.get(String(company._id))?.count || 0, thumbsDown: downMap.get(String(company._id))?.count || 0,
      calls: u.calls || 0, tokens: (u.inputTokens || 0) + (u.outputTokens || 0), equivalentCostUsd: Number((u.equivalentCostUsd || 0).toFixed(4)), rateLimited: u.rateLimited || 0,
    };
  });
  const totals = rows.reduce((sum, row) => ({
    aiReplies: sum.aiReplies + row.aiReplies, calls: sum.calls + row.calls, tokens: sum.tokens + row.tokens,
    handoffs: sum.handoffs + row.handoffs, equivalentCostUsd: sum.equivalentCostUsd + row.equivalentCostUsd, assistantsOn: sum.assistantsOn + (row.assistantOn ? 1 : 0),
  }), { aiReplies: 0, calls: 0, tokens: 0, handoffs: 0, equivalentCostUsd: 0, assistantsOn: 0 });
  // Usage not tied to a company (eval runs, platform jobs).
  const platformCalls = usageMap.get('null')?.calls || 0;
  return res.json({
    platform: { ...aiStatus(), ...platformSwitch.current() }, plans: plans(), tiers: TIERS,
    month: since.toISOString().slice(0, 7), totals: { ...totals, equivalentCostUsd: Number(totals.equivalentCostUsd.toFixed(4)), platformCalls },
    companies: rows, queue: { mode: queueMode(), stats: queues },
  });
};

exports.setPlatform = async (req, res) => {
  const reason = reasonOf(req.body);
  if (typeof req.body?.paused !== 'boolean') return res.status(400).json({ message: 'paused must be true or false' });
  if (!reason) return res.status(400).json({ message: 'A reason is required' });
  const state = await platformSwitch.setPaused(req.body.paused, { reason, userId: req.user._id });
  const doc = await PlatformSetting.findOne({ key: 'ai' }).select('_id').lean();
  await AuditEvent.create({ actor: req.user._id, action: req.body.paused ? 'ai.platform.pause' : 'ai.platform.resume', targetType: 'PlatformSetting', targetId: doc._id, reason, requestId: req.requestId });
  broadcastPlatform('ai');
  return res.json({ platform: { ...aiStatus(), ...state } });
};

const { changedPhoneProblem } = require('../utils/credentials');

const companySchema = z.object({
  tier: z.enum(['free', 'pro', 'business']).optional(),
  aiReplyLimit: z.number().int().min(0).max(1_000_000).nullable().optional(),
  aiSuspended: z.boolean().optional(),
  whatsappPhoneNumberId: z.string().trim().regex(/^\d{6,30}$/, 'Use the numeric phone number id from Meta').or(z.literal('')).optional(),
  whatsappDisplayPhone: z.string().trim().max(30).optional(),
  reason: z.string().trim().min(3).max(300),
}).strict();

exports.setCompany = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Company not found' });
  const parsed = companySchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; ') });
  const { reason, ...changes } = parsed.data;
  const company = await Company.findById(req.params.id);
  if (!company) return res.status(404).json({ message: 'Company not found' });
  // Same 11-digit rule as every other phone on Dastak; empty clears it, and a number saved before the rule may be sent back unchanged.
  const phoneIssue = changes.whatsappDisplayPhone !== undefined ? changedPhoneProblem(changes.whatsappDisplayPhone, company.whatsapp?.displayPhone) : null;
  if (phoneIssue) return res.status(400).json({ message: `WhatsApp display phone: ${phoneIssue}` });
  const before = { tier: company.plan?.tier || 'free', aiReplyLimit: company.plan?.aiReplyLimit ?? null, aiSuspended: Boolean(company.plan?.aiSuspended) };
  if (changes.tier) company.set('plan.tier', changes.tier);
  if (changes.aiReplyLimit !== undefined) company.set('plan.aiReplyLimit', changes.aiReplyLimit);
  if (changes.aiSuspended !== undefined) {
    company.set('plan.aiSuspended', changes.aiSuspended);
    company.set('plan.aiSuspendedReason', changes.aiSuspended ? reason : '');
    company.set('plan.aiSuspendedAt', changes.aiSuspended ? new Date() : null);
  }
  if (changes.whatsappPhoneNumberId !== undefined) {
    const id = changes.whatsappPhoneNumberId;
    if (id && await Company.exists({ _id: { $ne: company._id }, 'whatsapp.phoneNumberId': id })) return res.status(409).json({ message: 'That WhatsApp number is already connected to another business' });
    company.set('whatsapp.phoneNumberId', id || undefined);
    company.set('whatsapp.enabled', Boolean(id));
  }
  if (changes.whatsappDisplayPhone !== undefined) company.set('whatsapp.displayPhone', changes.whatsappDisplayPhone);
  await company.save();
  await AuditEvent.create({ actor: req.user._id, action: 'ai.company.update', targetType: 'Company', targetId: company._id, reason, metadata: { before, after: changes }, requestId: req.requestId });
  broadcastPlatform('ai');
  return res.json({ company: { _id: company._id, plan: company.plan, effective: planFor(company) } });
};

/** Conversations worth a human look: guardrail blocks, thumbs-down, flagged customer input. */
exports.safetyQueue = async (req, res) => {
  const days = Math.min(90, Math.max(1, Number.parseInt(req.query.days, 10) || 30));
  const since = new Date(Date.now() - days * 86400000);
  const rows = await ChatMessage.aggregate([
    { $match: { createdAt: { $gte: since }, $or: [{ 'flags.0': { $exists: true } }, { senderRole: 'ai', 'aiMeta.guardrail.passed': false }, { senderRole: 'ai', 'feedback.rating': 'down' }] } },
    { $project: {
      booking: 1, company: 1, createdAt: 1,
      kinds: { $concatArrays: [
        { $ifNull: ['$flags', []] },
        { $cond: [{ $eq: ['$aiMeta.guardrail.passed', false] }, ['guardrail'], []] },
        { $cond: [{ $eq: ['$feedback.rating', 'down'] }, ['thumbs_down'], []] },
      ] },
    } },
    { $unwind: '$kinds' },
    { $group: { _id: '$booking', company: { $first: '$company' }, kinds: { $addToSet: '$kinds' }, count: { $sum: 1 }, lastAt: { $max: '$createdAt' } } },
    { $sort: { lastAt: -1 } }, { $limit: 100 },
    { $lookup: { from: 'companies', localField: 'company', foreignField: '_id', as: 'companyDoc' } },
    { $lookup: { from: 'bookings', localField: '_id', foreignField: '_id', as: 'bookingDoc' } },
  ]);
  return res.json({
    days,
    items: rows.map((row) => ({ bookingId: row._id, reference: row.bookingDoc[0]?.reference, company: row.companyDoc[0]?.name, kinds: row.kinds.sort(), count: row.count, lastAt: row.lastAt })),
  });
};

/** Transcript with names, phones, emails, cards and CNICs masked; unmasking needs a reason and is audited. */
exports.transcript = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.bookingId)) return res.status(404).json({ message: 'Conversation not found' });
  const booking = await Booking.findById(req.params.bookingId).populate('company', 'name').lean();
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  const unmask = req.query.unmask === '1';
  const reason = String(req.query.reason || '').trim().slice(0, 300);
  if (unmask && reason.length < 3) return res.status(400).json({ message: 'Give a reason to view unmasked text' });
  if (unmask) await AuditEvent.create({ actor: req.user._id, action: 'ai.transcript.unmask', targetType: 'Booking', targetId: booking._id, reason, requestId: req.requestId });
  const [messages, state] = await Promise.all([
    ChatMessage.find({ booking: booking._id }).sort({ createdAt: 1 }).limit(300).lean(),
    AiConversationState.findOne({ booking: booking._id }).lean(),
  ]);
  const customerName = booking.customerName || '';
  const clean = (text) => (unmask ? text : maskContact(text, [customerName]));
  return res.json({
    masked: !unmask,
    booking: { _id: booking._id, reference: booking.reference, company: booking.company?.name, customer: unmask ? customerName : 'Customer', status: booking.status },
    state: state ? { mode: state.mode, handoff: state.handoff, aiTurnsToday: state.aiTurnsToday } : null,
    messages: messages.map((message) => ({
      _id: message._id, senderRole: message.senderRole, text: clean(message.text), createdAt: message.createdAt, flags: message.flags || [],
      ai: message.aiMeta ? { kind: message.aiMeta.kind, model: message.aiMeta.model, confidence: message.aiMeta.confidence, tools: (message.aiMeta.toolCalls || []).map((call) => call.name), guardrail: message.aiMeta.guardrail, sources: (message.aiMeta.sources || []).map((source) => source.title) } : null,
      feedback: message.feedback?.rating || null,
    })),
  });
};

/** Latest offline/live eval runs written by `npm run eval:chat`. */
exports.evals = async (req, res) => {
  const dir = path.join(__dirname, '..', '..', 'evals', 'chat', 'results');
  let files = [];
  try { files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort().reverse().slice(0, 10); } catch { files = []; }
  const runs = files.map((name) => {
    try {
      const run = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      return { file: name, live: run.live, at: run.at, passed: run.passed, total: run.total, failed: run.results.filter((result) => !result.passed).map((result) => ({ id: result.id, failures: result.failures })) };
    } catch { return null; }
  }).filter(Boolean);
  return res.json({ runs });
};
