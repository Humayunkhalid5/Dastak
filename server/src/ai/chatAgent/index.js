// The AI assistant's hooks into Dastak chat.
//
//   onCustomerMessage / onHumanMessage   called by chatController.sendChatMessage
//   requestHandoff / resolveHandoff / pause / resume
//   processReplyJob                       the `chat.reply` background job
//
// Never throw into a web request: callers wrap these in safeHook().
const Booking = require('../../models/Booking');
const Company = require('../../models/Company');
const ChatMessage = require('../../models/ChatMessage');
const Notification = require('../../models/Notification');
const AiConversationState = require('../../models/AiConversationState');
const { nextState, effectiveMode, aiMaySpeak } = require('./handoff');
const { resolveAvailability, describeOpening, isOpenAt, nextOpenAt } = require('./availability');
const presence = require('../../realtime/presence');
const { emitTo } = require('../../realtime/emit');
const queues = require('../../queues');
const logger = require('../../utils/logger');

const REPLY_JOB = 'chat.reply';
const AI_FIRST_DELAY_SECONDS = 10;
const AWAY_REPEAT_MS = 6 * 60 * 60 * 1000;
// "Talk to a person" in English, Urdu and Roman Urdu.
const HUMAN_REQUEST = /\b(talk|speak|chat)\s+(to|with)\s+(a\s+)?(real\s+)?(person|human|someone|agent|staff|owner|team)\b|\breal\s+person\b|\bhuman\s+please\b|insaan\s+se\s+baat|banday\s+se\s+baat|bande\s+se\s+baat|kisi\s+(insaan|bande|banday)\s+se|انسان\s+سے\s+بات/i;

const idOf = (value) => String(value?._id || value || '');

// --------------------------------------------------------------- messages
/** Customers never see aiMeta or staff feedback. */
function forViewer(message, viewerRole) {
  const plain = message?.toObject ? message.toObject() : { ...message };
  if (viewerRole === 'customer') {
    delete plain.aiMeta;
    delete plain.feedback;
    delete plain.flags;
  }
  return plain;
}

function broadcastMessage(message) {
  const full = forViewer(message, 'company');
  const customerView = forViewer(message, 'customer');
  emitTo(`company:${idOf(message.company)}`, 'chat:message', full);
  // The booking room holds customer sockets too, so it gets the customer view.
  emitTo([`booking:${idOf(message.booking)}`, `customer:${idOf(message.customer)}`], 'chat:message', customerView);
}

async function postMessage({ booking, company, senderRole, text, aiMeta, bookingDraft }) {
  const sender = company.owner;
  if (!sender) throw new Error('Company has no owner account to send as');
  const message = await ChatMessage.create({
    booking: booking._id, company: company._id, customer: booking.customer, sender, senderRole, text: String(text).slice(0, 2000), aiMeta, bookingDraft,
  });
  await Booking.updateOne({ _id: booking._id }, { $set: { updatedAt: new Date() } });
  broadcastMessage(message);
  return message;
}

// --------------------------------------------------------------- state
async function loadState(booking) {
  return AiConversationState.findOneAndUpdate(
    { booking: booking._id },
    { $setOnInsert: { company: booking.company?._id || booking.company, customer: booking.customer?._id || booking.customer, mode: 'idle' } },
    { new: true, upsert: true, setDefaultsOnInsert: true },
  );
}

async function applyEvent(stateDoc, event, settings, now = new Date()) {
  const next = nextState(stateDoc.toObject(), event, settings, now);
  delete next._id;
  delete next.__v;
  delete next.createdAt;
  delete next.updatedAt;
  stateDoc.set(next);
  await stateDoc.save();
  return stateDoc;
}

/** What the thread header shows. Customers get a reduced view. */
async function stateView(stateDoc, company, viewerRole = 'company', now = new Date()) {
  const settings = company?.aiSettings || {};
  const availability = resolveAvailability(company, now, { onlineCount: await presence.onlineCount(company?._id) });
  const mode = effectiveMode(stateDoc || {}, now);
  const assistantOn = Boolean(settings.enabled && settings.mode !== 'off');
  let banner = null;
  if (mode === 'handoff_pending') banner = 'waiting_for_person';
  else if (availability.available) banner = 'team_online';
  else if (assistantOn && mode !== 'paused' && mode !== 'human') banner = 'ai_answering';
  const expectedBy = availability.available ? null : describeOpening(availability.nextOpenAt, settings, now) || null;
  const view = { bookingId: idOf(stateDoc?.booking), mode, banner, expectedBy, teamOnline: availability.available, assistantOn };
  if (viewerRole !== 'customer') {
    Object.assign(view, {
      availability: availability.reason,
      onlineCount: availability.onlineCount,
      handoff: stateDoc?.handoff?.at && !stateDoc.handoff.resolvedAt ? stateDoc.handoff : null,
      humanActiveUntil: stateDoc?.humanActiveUntil || null,
      aiTurnsToday: stateDoc?.aiTurnsToday || 0,
    });
  }
  return view;
}

async function broadcastState(stateDoc, booking, company) {
  const [companyView, customerView] = await Promise.all([stateView(stateDoc, company, 'company'), stateView(stateDoc, company, 'customer')]);
  emitTo(`company:${idOf(company)}`, 'ai:state', companyView);
  emitTo([`booking:${idOf(booking)}`, `customer:${idOf(booking.customer)}`], 'ai:state', customerView);
}

async function companyWithSettings(companyOrId) {
  if (companyOrId?.aiSettings && companyOrId.owner !== undefined) return companyOrId;
  return Company.findById(idOf(companyOrId)).select('name owner approvalStatus aiSettings businessCategory city').lean();
}

// --------------------------------------------------------------- hooks
async function scheduleReply(booking, company, triggerMessageId) {
  const settings = company.aiSettings || {};
  const delaySeconds = settings.mode === 'ai_first' ? AI_FIRST_DELAY_SECONDS : (settings.graceSeconds || 90);
  return queues.enqueue(queues.QUEUE_NAMES.AI, REPLY_JOB, { bookingId: idOf(booking), triggerMessageId: idOf(triggerMessageId) }, {
    jobId: `reply:${idOf(booking)}`, delayMs: delaySeconds * 1000, attempts: 3, backoffMs: 5000,
  });
}

async function onCustomerMessage({ booking, message }) {
  const company = await companyWithSettings(booking.company);
  if (!company || company.approvalStatus !== 'approved') return null;
  const settings = company.aiSettings || {};
  let state = await loadState(booking);
  state = await applyEvent(state, { type: 'customer_message' }, settings);

  if (HUMAN_REQUEST.test(message.text || '')) {
    return requestHandoff({ booking, company, reason: 'customer_request', summary: String(message.text).slice(0, 300), by: 'customer', state });
  }
  // Assistant off: the reply job still runs so the customer gets the away
  // notice when nobody is available (as the settings page promises).
  if (settings.mode === 'off' || !aiMaySpeak(state)) return state;
  // The assistant cannot see photos or hear voice notes: those wait for the team.
  if (message.attachment?.kind && !String(message.text || '').trim()) return state;
  await scheduleReply(booking, company, message._id);
  return state;
}

async function onHumanMessage({ booking, userId }) {
  const company = await companyWithSettings(booking.company);
  if (!company) return null;
  let state = await loadState(booking);
  state = await applyEvent(state, { type: 'human_message', userId }, company.aiSettings || {});
  await broadcastState(state, booking, company);
  return state;
}

async function notifyCompany(company, { title, message, referenceId, link }) {
  const notification = await Notification.create({ recipientCompany: company._id, title, message, type: 'ai', referenceId, link, read: false });
  emitTo(`company:${idOf(company)}`, 'notification:new', notification);
  return notification;
}

async function requestHandoff({ booking, company, reason = 'customer_request', summary = '', urgency = 'normal', by = 'customer', state }) {
  company = await companyWithSettings(company || booking.company);
  let stateDoc = state || await loadState(booking);
  const alreadyPending = effectiveMode(stateDoc) === 'handoff_pending';
  stateDoc = await applyEvent(stateDoc, { type: 'request_human', reason, summary, urgency }, company.aiSettings || {});
  if (!alreadyPending) {
    const availability = resolveAvailability(company, new Date(), { onlineCount: await presence.onlineCount(company._id) });
    const when = availability.available ? 'shortly' : (describeOpening(availability.nextOpenAt, company.aiSettings) ? `by ${describeOpening(availability.nextOpenAt, company.aiSettings)}` : 'as soon as they can');
    await postMessage({
      booking, company, senderRole: 'system', text: `I've asked the ${company.name} team to reply. They'll get back to you ${when}.`, aiMeta: { kind: 'handoff' },
    });
    await notifyCompany(company, {
      title: 'Customer needs you',
      message: `${booking.reference}: ${by === 'customer' ? 'the customer asked for a person' : 'the AI assistant handed this chat to your team'}${summary ? ` ("${summary.slice(0, 120)}")` : ''}.`,
      referenceId: booking.reference,
      link: `/company/chat?booking=${idOf(booking)}`,
    });
    emitTo(`company:${idOf(company)}`, 'ai:handoff', { bookingId: idOf(booking), reason, summary, urgency });
  }
  await broadcastState(stateDoc, booking, company);
  return stateDoc;
}

async function controlConversation({ booking, type, userId }) {
  const company = await companyWithSettings(booking.company);
  let state = await loadState(booking);
  state = await applyEvent(state, { type, userId }, company.aiSettings || {});
  await broadcastState(state, booking, company);
  return { state, company };
}

// --------------------------------------------------------------- the job
const lastCustomerMessage = (messages) => [...messages].reverse().find((message) => message.senderRole === 'customer');

function awayText(company, availability, now) {
  const custom = String(company.aiSettings?.awayMessage || '').trim();
  const opening = describeOpening(availability.nextOpenAt, company.aiSettings || {}, now);
  if (custom) return opening && !custom.includes('{opening}') ? custom : custom.replace('{opening}', opening || 'soon');
  const reason = availability.reason === 'closed' ? `${company.name} is closed right now`
    : availability.reason === 'manual_busy' ? `The ${company.name} team is busy with other customers right now`
      : `The ${company.name} team is away right now`;
  return `Thanks for your message! ${reason}${opening ? `, and we open ${opening}` : ''}. The team will reply as soon as they're back.`;
}

/** Should the assistant speak for this mode and availability? */
function shouldReply(settings, availability) {
  switch (settings.mode) {
    case 'ai_first': return true;
    case 'after_hours': return !availability.openNow;
    case 'when_unavailable': return !availability.available;
    default: return false;
  }
}

/**
 * Was an away message already sent in the current away period? Outside
 * business hours the period lasts until the next opening (so a customer
 * writing at 23:00 and again at 05:00 gets one notice); during open hours
 * with nobody online it lasts AWAY_REPEAT_MS. A staff reply ends it.
 */
function awayAlreadySent(state, settings = {}, now = new Date()) {
  if (!state?.awaySentAt) return false;
  const sentAt = new Date(state.awaySentAt);
  if (state.lastHumanMessageAt && new Date(state.lastHumanMessageAt) >= sentAt) return false;
  if ((settings.businessHours || []).length && !isOpenAt(settings, sentAt)) {
    const reopen = nextOpenAt(settings, sentAt);
    if (reopen) return now < reopen;
  }
  return now - sentAt < AWAY_REPEAT_MS;
}

/**
 * `chat.reply` job. Re-checks everything (a human may have answered while
 * the job waited), then sends an AI answer when AI is usable, otherwise the
 * away message once per away period.
 */
async function processReplyJob(job, { now = new Date(), runAgent } = {}) {
  const booking = await Booking.findById(job.data.bookingId);
  if (!booking) return { skipped: 'booking_missing' };
  const company = await Company.findById(booking.company).select('name owner approvalStatus aiSettings plan businessCategory city description deliveryFee fulfillmentOptions areas rating phone');
  if (!company || company.approvalStatus !== 'approved') return { skipped: 'company_not_approved' };
  const settings = company.aiSettings || {};
  if (settings.mode === 'off') return { skipped: 'assistant_off' };

  const recent = await ChatMessage.find({ booking: booking._id }).sort({ createdAt: -1 }).limit(20).lean();
  const messages = recent.reverse();
  const lastCustomer = lastCustomerMessage(messages);
  if (!lastCustomer) return { skipped: 'no_customer_message' };
  const answered = messages.some((message) => message.senderRole !== 'customer' && message.createdAt > lastCustomer.createdAt);
  if (answered) return { skipped: 'already_answered' };
  if (await presence.isStaffTyping(booking._id)) {
    // Someone is typing a reply: check again shortly instead of talking over them.
    await queues.enqueue(queues.QUEUE_NAMES.AI, REPLY_JOB, job.data, { jobId: `reply:${booking._id}:retry:${Date.now()}`, delayMs: 15000 });
    return { skipped: 'staff_typing' };
  }

  let state = await loadState(booking);
  if (!aiMaySpeak(state, now)) return { skipped: `mode_${effectiveMode(state, now)}` };
  const availability = resolveAvailability(company, now, { onlineCount: await presence.onlineCount(company._id) });
  if (!settings.enabled) {
    // Assistant turned off: only the away notice, once per away period, when nobody can answer.
    if (availability.available) return { skipped: 'team_available' };
    if (awayAlreadySent(state, settings, now)) return { skipped: 'away_already_sent', reason: 'assistant_off' };
    await postMessage({ booking, company, senderRole: 'system', text: awayText(company, availability, now), aiMeta: { kind: 'away' } });
    state.awaySentAt = now;
    await state.save();
    await broadcastState(state, booking, company);
    return { sent: 'away', reason: 'assistant_off' };
  }
  if (!shouldReply(settings, availability)) return { skipped: 'team_available' };

  const agent = runAgent || require('./orchestrator').maybeRunAgent;
  const agentResult = agent ? await agent({ booking, company, state, messages, availability, now, jobId: String(job.id) }) : null;
  if (agentResult?.handled) return agentResult;
  if (agentResult?.reason === 'rate_limited' && !job.data.rateRetry) {
    // Free-tier minute limit: try once more after it resets before falling back.
    const delaySeconds = Math.min(Math.max(Number(agentResult.retryAfterSeconds) || 30, 10), 60);
    await queues.enqueue(queues.QUEUE_NAMES.AI, REPLY_JOB, { ...job.data, rateRetry: 1 }, { jobId: `reply:${booking._id}:rate:${Date.now()}`, delayMs: delaySeconds * 1000 });
    return { skipped: 'rate_limited_retry', delaySeconds };
  }

  // No AI answer (AI off, no key, quota reached, provider limit): the away
  // notice once per away period, plus an answer from the company's own data
  // (catalogue, hours, profile, the customer's bookings, knowledge base) when
  // the customer's question matches it.
  const awaySent = awayAlreadySent(state, settings, now);
  let offline = null;
  try {
    offline = await require('../offline').answerQuestion({ company, customerId: booking.customer, question: lastCustomer.text, now });
  } catch (error) {
    logger.warn({ err: error.message, bookingId: String(booking._id) }, 'offline answer failed');
  }
  // A repeated "hello?" while away is a nudge, not a question: the notice already answered it.
  if (awaySent && ['greeting', 'thanks'].includes(offline?.intent)) offline = null;
  if (awaySent && !offline?.text) return { skipped: 'away_already_sent', reason: agentResult?.reason };
  if (!awaySent) {
    await postMessage({ booking, company, senderRole: 'system', text: awayText(company, availability, now), aiMeta: { kind: 'away' } });
    state.awaySentAt = now;
    await state.save();
  }
  if (offline?.text) {
    await postMessage({ booking, company, senderRole: 'ai', text: offline.text, aiMeta: { kind: 'offline_reply', confidence: 'medium', sources: (offline.sources || []).slice(0, 8) } });
  }
  await broadcastState(state, booking, company);
  return { sent: awaySent ? 'offline' : 'away', answered: offline?.intent || null, reason: agentResult?.reason || null };
}

module.exports = {
  REPLY_JOB, HUMAN_REQUEST,
  forViewer, broadcastMessage, postMessage, loadState, applyEvent, stateView, broadcastState,
  onCustomerMessage, onHumanMessage, requestHandoff, awayAlreadySent, controlConversation, notifyCompany, processReplyJob, shouldReply, awayText,
};
