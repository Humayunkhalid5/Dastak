// Phase 4 staff helpers: suggested chat replies, chat summaries, review reply
// drafts, service descriptions and the owner digest preview. Every helper
// returns a draft; staff edit and send/save it themselves.
const Booking = require('../models/Booking');
const ChatMessage = require('../models/ChatMessage');
const Company = require('../models/Company');
const Review = require('../models/Review');
const AiConversationState = require('../models/AiConversationState');
const { llmUsable } = require('../ai/chatAgent/orchestrator');
const assist = require('../ai/copilot');
const { buildDigest } = require('../ai/copilot/digest');

const AI_OFF = { message: 'AI writing help is off. Add GROQ_API_KEY and set AI_ENABLED=true in server/.env to turn it on.', code: 'ai_unavailable' };

function requireLlm(res, company) {
  if (llmUsable(company)) return true;
  if (company?.plan?.aiSuspended) res.status(403).json({ message: 'AI features are paused for this business by Dastak support.', code: 'ai_suspended' });
  else res.status(503).json(AI_OFF);
  return false;
}

async function respond(res, work) {
  try {
    return await work();
  } catch (error) {
    if (error.status === 429) return res.status(429).json({ message: error.message });
    if (error.name === 'AiDisabledError') return res.status(503).json(AI_OFF);
    throw error;
  }
}

async function companyBooking(req) {
  return Booking.findOne({ _id: req.params.bookingId, company: req.company._id });
}

exports.suggestReply = async (req, res) => {
  const booking = await companyBooking(req);
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  if (!requireLlm(res, req.company)) return undefined;
  const [company, messages] = await Promise.all([
    Company.findById(req.company._id),
    ChatMessage.find({ booking: booking._id }).sort({ createdAt: -1 }).limit(30).lean(),
  ]);
  if (!messages.some((message) => message.senderRole === 'customer')) return res.status(400).json({ message: 'The customer has not written anything yet' });
  return respond(res, async () => {
    const suggestion = await assist.suggestReply({ company, booking, messages: messages.reverse(), userId: req.user._id });
    return res.json({ suggestion });
  });
};

/** Rolling summary, cached in AiConversationState until new messages arrive. */
exports.chatSummary = async (req, res) => {
  const booking = await companyBooking(req);
  if (!booking) return res.status(404).json({ message: 'Conversation not found' });
  const messageCount = await ChatMessage.countDocuments({ booking: booking._id });
  const state = await AiConversationState.findOne({ booking: booking._id });
  const cached = state?.summary?.text ? { summary: state.summary.text, updatedAt: state.summary.updatedAt, messageCount: state.summary.messageCount } : null;
  const fresh = cached && cached.messageCount === messageCount;
  if (fresh || (cached && req.query.refresh !== '1')) return res.json({ ...cached, stale: !fresh, llm: llmUsable(req.company) });
  if (messageCount < 4) return res.json({ summary: null, messageCount, note: 'Short conversations do not need a summary' });
  if (!requireLlm(res, req.company)) return undefined;
  const [company, messages] = await Promise.all([
    Company.findById(req.company._id),
    ChatMessage.find({ booking: booking._id }).sort({ createdAt: -1 }).limit(60).lean(),
  ]);
  return respond(res, async () => {
    const text = await assist.summarizeChat({ company, booking, messages: messages.reverse(), userId: req.user._id });
    const summary = { text, updatedAt: new Date(), messageCount };
    await AiConversationState.findOneAndUpdate(
      { booking: booking._id },
      { $set: { summary }, $setOnInsert: { company: booking.company, customer: booking.customer } },
      { upsert: true, new: true },
    );
    return res.json({ summary: text, updatedAt: summary.updatedAt, messageCount, stale: false, llm: true });
  });
};

exports.draftReviewReply = async (req, res) => {
  const review = await Review.findOne({ _id: req.params.id, company: req.company._id }).populate('customer', 'name').lean();
  if (!review) return res.status(404).json({ message: 'Review not found' });
  if (!requireLlm(res, req.company)) return undefined;
  const company = await Company.findById(req.company._id);
  return respond(res, async () => {
    const draft = await assist.draftReviewReply({ company, review, customerName: review.customer?.name?.split(' ')[0], userId: req.user._id });
    // Low ratings are flagged so the owner reads the draft before posting.
    return res.json({ draft, needsOwnerReview: review.rating <= 2 });
  });
};

exports.writeServiceDescription = async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 120);
  if (name.length < 2) return res.status(400).json({ message: 'Enter the item name first' });
  if (!requireLlm(res, req.company)) return undefined;
  const company = await Company.findById(req.company._id);
  return respond(res, async () => {
    const description = await assist.writeServiceDescription({
      company, name,
      category: String(req.body?.category || '').slice(0, 80),
      pricePKR: Number(req.body?.price) || undefined,
      notes: String(req.body?.notes || req.body?.description || '').slice(0, 1000),
      userId: req.user._id,
    });
    return res.json({ description: description.slice(0, 1000) });
  });
};

exports.digestPreview = async (req, res) => {
  const company = await Company.findById(req.company._id);
  return res.json(await buildDigest(company));
};
