// Company knowledge base, knowledge gaps and the assistant test console.
const { z } = require('zod');
const AiKnowledgeItem = require('../models/AiKnowledgeItem');
const AiKnowledgeGap = require('../models/AiKnowledgeGap');
const AiKnowledgeChunk = require('../models/AiKnowledgeChunk');
const ChatMessage = require('../models/ChatMessage');
const Company = require('../models/Company');
const Service = require('../models/Service');
const { scheduleIngest, scheduleCompanySync, removeItemChunks } = require('../ai/rag/indexer');
const { retrieve } = require('../ai/rag/retriever');
const { extractText } = require('../ai/rag/extract');
const { runAgentTurn, llmUsable, meter } = require('../ai/chatAgent/orchestrator');
const { resolveAvailability } = require('../ai/chatAgent/availability');
const presence = require('../realtime/presence');

const MAX_ITEMS = 1000;
const { planFor } = require('../config/plans');
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const itemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('faq'), question: z.string().trim().min(3).max(500), answer: z.string().trim().min(1).max(4000) }),
  z.object({ type: z.literal('policy'), policyKind: z.enum(['delivery', 'cancellation', 'warranty', 'payment', 'returns', 'other']).default('other'), title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20000) }),
  z.object({ type: z.literal('note'), title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20000) }),
]);

function badRequest(res, error) {
  return res.status(400).json({ message: error.issues.map((issue) => `${issue.path.join('.') || 'item'}: ${issue.message}`).join('; ') });
}

const view = (item) => {
  const plain = item.toObject ? item.toObject() : { ...item };
  if (plain.file) delete plain.file.text;
  return plain;
};

exports.listKnowledge = async (req, res) => {
  const companyId = req.company._id;
  const [items, services, chunkCount] = await Promise.all([
    AiKnowledgeItem.find({ company: companyId }).sort({ updatedAt: -1 }).limit(MAX_ITEMS).lean(),
    Service.countDocuments({ company: companyId, status: 'Active' }),
    AiKnowledgeChunk.countDocuments({ company: companyId }),
  ]);
  const lastSync = await AiKnowledgeChunk.findOne({ company: companyId, sourceType: { $in: ['company', 'service'] } }).sort({ updatedAt: -1 }).select('updatedAt').lean();
  return res.json({
    items: items.map(view),
    summary: {
      profile: true,
      services,
      faqs: items.filter((item) => item.type === 'faq').length,
      policies: items.filter((item) => item.type === 'policy').length,
      notes: items.filter((item) => item.type === 'note').length,
      files: items.filter((item) => item.type === 'file').length,
      chunks: chunkCount,
      lastSyncAt: lastSync?.updatedAt || null,
    },
  });
};

exports.createKnowledge = async (req, res) => {
  const allowed = planFor(req.company).knowledgeItems;
  if (await AiKnowledgeItem.countDocuments({ company: req.company._id }) >= allowed) return res.status(400).json({ message: `Your plan allows ${allowed} knowledge items. Remove some or upgrade your plan.`, code: 'plan_limit' });
  const parsed = itemSchema.safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, parsed.error);
  const item = await AiKnowledgeItem.create({ ...parsed.data, company: req.company._id, origin: req.body?.origin === 'gap' ? 'gap' : 'manual', createdBy: req.user._id, updatedBy: req.user._id });
  await scheduleIngest(item._id);
  return res.status(201).json({ item: view(item) });
};

exports.updateKnowledge = async (req, res) => {
  const item = await AiKnowledgeItem.findOne({ _id: req.params.id, company: req.company._id });
  if (!item) return res.status(404).json({ message: 'Knowledge item not found' });
  if (item.type === 'file') {
    if (typeof req.body?.title === 'string') item.title = req.body.title.trim().slice(0, 200);
  } else {
    const parsed = itemSchema.safeParse({ ...req.body, type: item.type });
    if (!parsed.success) return badRequest(res, parsed.error);
    item.set(parsed.data);
  }
  item.updatedBy = req.user._id;
  item.status = 'pending';
  await item.save();
  await scheduleIngest(item._id);
  return res.json({ item: view(item) });
};

exports.deleteKnowledge = async (req, res) => {
  const item = await AiKnowledgeItem.findOneAndDelete({ _id: req.params.id, company: req.company._id });
  if (!item) return res.status(404).json({ message: 'Knowledge item not found' });
  await removeItemChunks(item);
  return res.status(204).end();
};

/** Upload a PDF / .docx / .txt as a data URL; its text is extracted and indexed. */
exports.uploadKnowledgeFile = async (req, res) => {
  const { name = 'document', data } = req.body || {};
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(data || ''));
  if (!match) return res.status(400).json({ message: 'Send the file as a base64 data URL' });
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > MAX_FILE_BYTES) return res.status(413).json({ message: 'Files must be under 5 MB' });
  const text = (await extractText({ buffer, mimeType: match[1], name: String(name) })).trim();
  if (text.length < 20) return res.status(400).json({ message: 'No readable text found in this file (scanned PDFs are not supported yet)' });
  if (await AiKnowledgeItem.countDocuments({ company: req.company._id }) >= planFor(req.company).knowledgeItems) return res.status(400).json({ message: 'Your plan knowledge item limit is reached. Remove some or upgrade your plan.', code: 'plan_limit' });
  const item = await AiKnowledgeItem.create({
    company: req.company._id, type: 'file', title: String(req.body.title || name).trim().slice(0, 200),
    file: { name: String(name).slice(0, 200), mimeType: match[1], size: buffer.length, text },
    createdBy: req.user._id, updatedBy: req.user._id,
  });
  await scheduleIngest(item._id);
  return res.status(201).json({ item: view(item) });
};

exports.resync = async (req, res) => {
  await scheduleCompanySync(req.company._id);
  const items = await AiKnowledgeItem.find({ company: req.company._id }).select('_id').lean();
  await Promise.all(items.map((item) => scheduleIngest(item._id)));
  return res.status(202).json({ queued: items.length + 1 });
};

// ------------------------------------------------------------------ gaps
exports.listGaps = async (req, res) => {
  const gaps = await AiKnowledgeGap.find({ company: req.company._id, status: 'open' }).sort({ count: -1, lastAskedAt: -1 }).limit(50).lean();
  return res.json({ gaps });
};

exports.answerGap = async (req, res) => {
  const gap = await AiKnowledgeGap.findOne({ _id: req.params.id, company: req.company._id, status: 'open' });
  if (!gap) return res.status(404).json({ message: 'Gap not found' });
  const parsed = itemSchema.safeParse({ type: 'faq', question: req.body?.question || gap.question, answer: req.body?.answer });
  if (!parsed.success) return badRequest(res, parsed.error);
  const item = await AiKnowledgeItem.create({ ...parsed.data, company: req.company._id, origin: 'gap', createdBy: req.user._id, updatedBy: req.user._id });
  gap.status = 'answered';
  gap.answeredItem = item._id;
  await gap.save();
  await scheduleIngest(item._id);
  return res.status(201).json({ item: view(item), gap });
};

exports.dismissGap = async (req, res) => {
  const gap = await AiKnowledgeGap.findOneAndUpdate({ _id: req.params.id, company: req.company._id }, { $set: { status: 'dismissed' } }, { new: true });
  if (!gap) return res.status(404).json({ message: 'Gap not found' });
  return res.json({ gap });
};

// ------------------------------------------------------------------ corrections
/** "Edit answer → save to knowledge" on an AI message in the inbox. */
exports.correctMessage = async (req, res) => {
  const message = await ChatMessage.findOne({ _id: req.params.messageId, company: req.company._id, senderRole: 'ai' });
  if (!message) return res.status(404).json({ message: 'AI message not found' });
  const correctedText = String(req.body?.correctedText || '').trim();
  if (!correctedText) return res.status(400).json({ message: 'correctedText is required' });
  const question = await ChatMessage.findOne({ booking: message.booking, senderRole: 'customer', createdAt: { $lt: message.createdAt } }).sort({ createdAt: -1 }).lean();
  let item = null;
  if (req.body?.saveAsFaq !== false && question) {
    item = await AiKnowledgeItem.create({
      company: req.company._id, type: 'faq', question: String(req.body?.question || question.text).slice(0, 500), answer: correctedText.slice(0, 4000), origin: 'correction', createdBy: req.user._id, updatedBy: req.user._id,
    });
    await scheduleIngest(item._id);
  }
  message.feedback = { rating: 'down', reason: 'corrected', by: req.user._id, at: new Date() };
  await message.save();
  return res.status(201).json({ item: item && view(item) });
};

// ------------------------------------------------------------------ test console
exports.testAssistant = async (req, res) => {
  const question = String(req.body?.question || '').trim().slice(0, 1000);
  if (!question) return res.status(400).json({ message: 'Ask a question to test' });
  const company = await Company.findById(req.company._id);
  const retrieval = await retrieve({ companyId: company._id, query: question, limit: 4 });
  const preview = retrieval.map((hit) => ({ source: hit.sourceTitle, type: hit.sourceType, text: hit.text.slice(0, 400), score: hit.score }));
  if (!llmUsable(company)) {
    return res.json({
      answer: null,
      llm: { usable: false, message: 'Add GROQ_API_KEY and set AI_ENABLED=true in server/.env to get real answers. Below is what the assistant would read.' },
      retrieval: preview, toolCalls: [], sources: [],
    });
  }
  const history = (Array.isArray(req.body?.history) ? req.body.history : []).slice(-8)
    .filter((turn) => ['user', 'assistant'].includes(turn?.role) && typeof turn.content === 'string')
    .map((turn) => ({ role: turn.role, content: turn.content.slice(0, 1000) }));
  const availability = resolveAvailability(company, new Date(), { onlineCount: await presence.onlineCount(company._id) });
  const turn = await runAgentTurn({
    company, booking: { _id: null }, customerId: null, history: [...history, { role: 'user', content: question }], availability, feature: 'test',
  });
  await meter(turn.calls, { company, feature: 'test' });
  if (turn.rateLimited) return res.status(429).json({ message: `The free AI tier is busy. Try again in ${turn.retryAfterSeconds || 30} seconds.` });
  return res.json({
    answer: turn.text, handoff: turn.handoff, toolCalls: turn.toolCalls, sources: turn.sources, guardrail: turn.guardrail, confidence: turn.confidence,
    model: turn.model, latencyMs: turn.latencyMs, retrieval: preview, llm: { usable: true },
  });
};
