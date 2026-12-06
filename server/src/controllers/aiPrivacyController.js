// Phase 5.8: a business can download or erase the AI data Dastak holds for it.
// Chat messages stay (they are the business's conversation record), but the
// AI details on them (model, tools, sources, feedback) are removed on erase.
const mongoose = require('mongoose');
const Company = require('../models/Company');
const ChatMessage = require('../models/ChatMessage');
const AiKnowledgeItem = require('../models/AiKnowledgeItem');
const AiKnowledgeChunk = require('../models/AiKnowledgeChunk');
const AiKnowledgeGap = require('../models/AiKnowledgeGap');
const AiConversationState = require('../models/AiConversationState');
const AiUsage = require('../models/AiUsage');
const AuditEvent = require('../models/AuditEvent');

const isOwner = (req, company) => String(company.owner) === String(req.user._id);

exports.exportData = async (req, res) => {
  const companyId = req.company._id;
  const [company, knowledge, gaps, states, usage, aiMessages] = await Promise.all([
    Company.findById(companyId).select('name aiSettings plan whatsapp.displayPhone').lean(),
    AiKnowledgeItem.find({ company: companyId }).lean(),
    AiKnowledgeGap.find({ company: companyId }).lean(),
    AiConversationState.find({ company: companyId }).select('booking mode handoff summary aiTurnsToday updatedAt').lean(),
    AiUsage.aggregate([
      { $match: { company: new mongoose.Types.ObjectId(String(companyId)) } },
      { $group: { _id: { month: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, feature: '$feature' }, calls: { $sum: 1 }, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' } } },
      { $sort: { '_id.month': -1 } },
    ]),
    ChatMessage.find({ company: companyId, senderRole: { $in: ['ai', 'system'] } }).select('booking senderRole text aiMeta feedback bookingDraft createdAt').sort({ createdAt: -1 }).limit(5000).lean(),
  ]);
  res.setHeader('Content-Disposition', `attachment; filename="dastak-ai-data-${new Date().toISOString().slice(0, 10)}.json"`);
  return res.json({
    exportedAt: new Date(), company,
    knowledge: knowledge.map((item) => ({ ...item, file: item.file ? { name: item.file.name, mimeType: item.file.mimeType, size: item.file.size, text: item.file.text } : undefined })),
    unansweredQuestions: gaps, conversations: states, usageByMonth: usage, aiMessages,
  });
};

exports.eraseData = async (req, res) => {
  const company = await Company.findById(req.company._id);
  if (!isOwner(req, company)) return res.status(403).json({ message: 'Only the business owner can erase AI data' });
  if (String(req.body?.confirm || '').trim().toUpperCase() !== 'ERASE') return res.status(400).json({ message: 'Type ERASE to confirm' });
  const scope = req.body?.scope === 'knowledge' ? 'knowledge' : 'all';
  const id = company._id;
  const result = {};
  result.knowledgeItems = (await AiKnowledgeItem.deleteMany({ company: id })).deletedCount;
  result.knowledgeChunks = (await AiKnowledgeChunk.deleteMany({ company: id, sourceType: { $nin: ['company', 'service'] } })).deletedCount;
  result.questions = (await AiKnowledgeGap.deleteMany({ company: id })).deletedCount;
  if (scope === 'all') {
    result.conversationStates = (await AiConversationState.deleteMany({ company: id })).deletedCount;
    result.usageRows = (await AiUsage.deleteMany({ company: id })).deletedCount;
    result.messagesCleaned = (await ChatMessage.updateMany({ company: id, $or: [{ aiMeta: { $exists: true } }, { feedback: { $exists: true } }, { flags: { $exists: true } }] }, { $unset: { aiMeta: 1, feedback: 1, flags: 1 } })).modifiedCount;
    company.set('aiSettings.enabled', false);
    company.set('aiSettings.mode', 'off');
    await company.save();
  }
  await AuditEvent.create({ actor: req.user._id, action: 'ai.data.erase', targetType: 'Company', targetId: id, reason: `Owner erased AI data (${scope})`, metadata: result, requestId: req.requestId });
  return res.json({ erased: result, scope });
};
