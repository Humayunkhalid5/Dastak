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
const { answerQuestion } = require('../ai/offline');
const { detectLanguage } = require('../ai/guardrails');
const logger = require('../utils/logger');

const AI_OFF = { message: 'AI writing help is off. Add GROQ_API_KEY and set AI_ENABLED=true in server/.env to turn it on.', code: 'ai_unavailable' };

function requireLlm(res, company) {
  if (llmUsable(company)) return true;
  if (company?.plan?.aiSuspended) res.status(403).json({ message: 'AI features are paused for this business by Dastak support.', code: 'ai_suspended' });
  else res.status(503).json(AI_OFF);
  return false;
}

// When no AI provider is set up (no GROQ_API_KEY / AI_ENABLED=false), the
// writing buttons still fill the field with a plain starting draft built from
// what the owner typed, so they never fail. The owner edits it before saving.
async function offlineServiceDescription({ company, name, category, price, notes, unit, kind }) {
  const { getWorkspace } = require('../config/companyWorkspace');
  const workspace = getWorkspace(company || {});
  const fulfillment = workspace.fulfillment || [];
  const isProduct = kind === 'product' || (fulfillment.includes('delivery') && !fulfillment.includes('onsite'));
  const what = category ? `${name} (${category.toLowerCase()})` : name;
  const where = company?.city ? ` in ${company.city}` : '';
  const parts = [isProduct
    ? `${what} from ${company?.name || 'our store'}${where}, checked before it is packed.`
    : `${what} by the ${company?.name || 'our'} team${where}, done neatly and on time.`];
  if (notes) parts.push(String(notes).trim().replace(/\s+/g, ' ').replace(/([^.!?])$/, '$1.'));
  else if (!isProduct) parts.push('We bring the tools needed, explain the work before we start and clean up when we finish.');
  if (fulfillment.includes('delivery')) parts.push(`Delivered${company?.areas?.length ? ` to ${company.areas.slice(0, 4).join(', ')}` : ''}${Number(company?.deliveryFee) > 0 ? ` (delivery fee PKR ${Number(company.deliveryFee).toLocaleString('en-PK')})` : ''}.`);
  else if (fulfillment.includes('onsite') && company?.areas?.length) parts.push(`Available at your place in ${company.areas.slice(0, 4).join(', ')}.`);
  if (Number(price) > 0) parts.push(`Price: PKR ${Number(price).toLocaleString('en-PK')}${unit ? ` ${unit}` : ''}.${isProduct ? '' : ' Any extra parts are agreed with you first.'}`);
  return parts.join(' ').slice(0, 800);
}

function offlineReviewReply({ companyName, customerName, rating }) {
  const hi = customerName ? `Hi ${customerName},` : 'Hi,';
  if (rating >= 4) return `${hi} thank you for the kind review and for choosing ${companyName}. We are glad the job went well and look forward to helping you again.`;
  if (rating === 3) return `${hi} thank you for your feedback. We are happy parts of the job went well and we would like to do better next time. Please tell us what we could improve.`;
  return `${hi} we are sorry the service did not meet your expectations. Please message us with your booking details so we can look into it and put things right.`;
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
  if (req.company?.plan?.aiSuspended) return requireLlm(res, req.company) && undefined;
  const [company, messages] = await Promise.all([
    Company.findById(req.company._id),
    ChatMessage.find({ booking: booking._id }).sort({ createdAt: -1 }).limit(30).lean(),
  ]);
  if (!messages.some((message) => message.senderRole === 'customer')) return res.status(400).json({ message: 'The customer has not written anything yet' });
  messages.reverse();
  // No model (or it failed): draft from the company's own catalogue, hours,
  // profile and knowledge base for the customer's latest question.
  const offline = async () => res.json({ suggestion: await offlineSuggestion({ company, booking, messages }), offline: true });
  if (!llmUsable(company)) return offline();
  try {
    const suggestion = await assist.suggestReply({ company, booking, messages, userId: req.user._id });
    if (suggestion) return res.json({ suggestion });
  } catch (error) {
    if (error.status === 429) return res.status(429).json({ message: error.message });
    logger.warn({ err: error.message }, 'suggest reply: model failed, using offline draft');
  }
  return offline();
};

async function offlineSuggestion({ company, booking, messages }) {
  const lastCustomer = [...messages].reverse().find((message) => message.senderRole === 'customer' && message.text);
  const answer = lastCustomer ? await answerQuestion({ company, customerId: booking.customer, question: lastCustomer.text }).catch(() => null) : null;
  if (answer?.text) return answer.text;
  const roman = detectLanguage(lastCustomer?.text || '') === 'roman-ur';
  return roman
    ? 'Message ka shukriya! Hum abhi check kar ke aap ko details batate hain.'
    : 'Thanks for your message! Let us check this and get back to you with the details shortly.';
}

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
  if (req.company?.plan?.aiSuspended) return requireLlm(res, req.company) && undefined;
  const [company, messages] = await Promise.all([
    Company.findById(req.company._id),
    ChatMessage.find({ booking: booking._id }).sort({ createdAt: -1 }).limit(60).lean(),
  ]);
  if (!llmUsable(company)) {
    // No model: a plain extractive summary (not cached, so a real one replaces it later).
    const ordered = [...messages].reverse().filter((message) => message.text);
    const asked = ordered.filter((message) => message.senderRole === 'customer').slice(-3).map((message) => `- Customer: ${message.text.replace(/\s+/g, ' ').slice(0, 140)}`);
    const lastTeam = [...ordered].reverse().find((message) => ['company', 'ai'].includes(message.senderRole));
    const last = ordered[ordered.length - 1];
    const lines = [...asked, lastTeam ? `- Last reply (${lastTeam.senderRole === 'ai' ? 'assistant' : 'team'}): ${lastTeam.text.replace(/\s+/g, ' ').slice(0, 140)}` : '- No reply from the team yet', last?.senderRole === 'customer' ? '- Open: the customer is waiting for a reply' : '- Open: nothing pending from the customer'];
    return res.json({ summary: lines.join('\n'), updatedAt: new Date(), messageCount, stale: false, llm: false });
  }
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
  if (req.company?.plan?.aiSuspended) return requireLlm(res, req.company) && undefined;
  if (!llmUsable(req.company)) {
    return res.json({ draft: offlineReviewReply({ companyName: req.company.name, customerName: review.customer?.name?.split(' ')[0], rating: review.rating }), needsOwnerReview: review.rating <= 2, offline: true });
  }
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
  if (req.company?.plan?.aiSuspended) return requireLlm(res, req.company) && undefined;
  const company = await Company.findById(req.company._id);
  const offline = async () => res.json({ description: await offlineServiceDescription({ company, name, kind: req.body?.kind, category: String(req.body?.category || '').slice(0, 80), price: req.body?.price, unit: String(req.body?.unit || '').slice(0, 40), notes: String(req.body?.notes || '').slice(0, 600) }), offline: true });
  if (!llmUsable(company)) return offline();
  try {
    const description = await assist.writeServiceDescription({
      company, name,
      category: String(req.body?.category || '').slice(0, 80),
      pricePKR: Number(req.body?.price) || undefined,
      notes: String(req.body?.notes || req.body?.description || '').slice(0, 1000),
      userId: req.user._id,
    });
    if (description) return res.json({ description: description.slice(0, 1000) });
  } catch (error) {
    if (error.status === 429) return res.status(429).json({ message: error.message });
    logger.warn({ err: error.message }, 'service description: model failed, using offline draft');
  }
  return offline();
};

exports.digestPreview = async (req, res) => {
  const company = await Company.findById(req.company._id);
  return res.json(await buildDigest(company));
};
