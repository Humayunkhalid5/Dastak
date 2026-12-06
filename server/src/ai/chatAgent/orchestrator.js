// The customer-facing agent: tool loop + guardrails + metering.
// (docs/ai-roadmap/AI_CHAT_AGENT_SPEC.md §6–§9)
const ChatMessage = require('../../models/ChatMessage');
const llm = require('../llm');
const { getAiConfig, aiStatus } = require('../config');
const { recordUsage } = require('../usage/ledger');
const { hasQuota, countReply } = require('../usage/quota');
const { toolsFor, definitions, runTool } = require('./tools');
const { PROMPT_VERSION, buildSystemPrompt, situationNote, historyToMessages } = require('./prompt');
const { checkInput, checkOutput, maskPii, detectLanguage } = require('../guardrails');

// "A team member will get back to you", "team se raabta", "koi insaan jawab dega"...
const PROMISES_PERSON = /\b(team( member)?|human|person|staff|someone from (the|our) team|insaan|banda)\b[^.!?\n]{0,60}\b(get back|reply|respond|contact|reach out|be in touch|raabta|rabta|jawab|call you)|\b(connect|transfer|hand) (you )?(over )?to (a |our )?(team|human|person|staff)/i;

const LANGUAGE_NAMES = { en: 'English', 'roman-ur': 'Roman Urdu (Urdu written in English letters)', ur: 'Urdu script' };
const { emitTo } = require('../../realtime/emit');
const { companyAiAllowed } = require('../platformSwitch');
const logger = require('../../utils/logger');

const FALLBACK_TEXT = "I'm not sure about that, so I've asked the team to reply to you directly.";

/** Is a real model usable right now? (kill switch + key) */
function llmUsable(company) {
  const status = aiStatus();
  if (!status.enabled || !status.providerReady) return false;
  // Platform pause and per-company suspension (Super Admin, Phase 5.5).
  return companyAiAllowed(company);
}

/**
 * One assistant turn. Pure apart from tool reads and model calls, so the same
 * code serves live chats, the owner's test console and the eval runner.
 * Returns { text, handoff, toolCalls, sources, guardrail, confidence, calls, rateLimited, model, provider, latencyMs }.
 */
async function runAgentTurn({ company, booking, customerId, history, availability, now = new Date(), feature = 'chat_reply', provider }) {
  const config = getAiConfig();
  const ctx = { company, booking, customerId, now, sources: [], groundedNumbers: new Set(), handoff: null, knowledgeMiss: null, bookingDraft: null };
  const tools = toolsFor(ctx);
  const lastUser = [...history].reverse().find((message) => message.role === 'user');
  const language = LANGUAGE_NAMES[detectLanguage(lastUser?.content || '')];
  const system = `${buildSystemPrompt(company)}\n\n${situationNote(company, availability, now)}\nThe customer's latest message is in ${language}. Write your reply, including any hand-off line, in ${language}.`;
  const messages = history.map((message) => ({ ...message, content: message.role === 'user' ? maskPii(message.content) : message.content }));
  const calls = [];
  const toolLog = [];
  const started = Date.now();
  let text = '';
  let last = null;

  const generate = async (extra = []) => {
    const result = await llm.generate({ feature, system, messages: [...messages, ...extra], tools: definitions(tools), provider, maxTokens: 700, temperature: 0.3 });
    calls.push(result);
    return result;
  };

  for (let step = 0; step < config.maxToolSteps; step += 1) {
    last = await generate();
    if (last.rateLimited) return { rateLimited: true, calls, retryAfterSeconds: last.retryAfterSeconds };
    if (!last.toolCalls?.length) { text = last.text || ''; break; }
    messages.push({ role: 'assistant', content: last.text || '', toolCalls: last.toolCalls });
    for (const call of last.toolCalls) {
      const outcome = await runTool(tools, call, ctx);
      toolLog.push({ name: call.name, ok: outcome.ok, ms: outcome.ms });
      messages.push({ role: 'tool', toolCallId: call.id, content: outcome.result });
    }
    if (ctx.handoff && step >= 0) {
      // Let the model write its short hand-off line, then stop.
      last = await generate();
      if (last.rateLimited) return { rateLimited: true, calls, retryAfterSeconds: last.retryAfterSeconds };
      text = last.toolCalls?.length ? '' : (last.text || '');
      break;
    }
  }

  let guardrail = checkOutput(text, { grounded: ctx.groundedNumbers, companyPhone: company.phone });
  let confidence = toolLog.some((entry) => entry.ok) ? 'high' : 'medium';
  if (!guardrail.passed && text) {
    // One rewrite with feedback, then give up safely.
    const retry = await generate([{ role: 'assistant', content: text }, { role: 'user', content: `[Reviewer, not the customer] Rewrite your last reply. ${guardrail.reason}` }]);
    if (retry.rateLimited) return { rateLimited: true, calls, retryAfterSeconds: retry.retryAfterSeconds };
    const second = checkOutput(retry.text, { grounded: ctx.groundedNumbers, companyPhone: company.phone });
    confidence = 'low';
    if (second.passed) { text = retry.text; guardrail = { passed: true, flags: [...guardrail.flags.map((flag) => `rewritten:${flag}`)] }; } else {
      text = FALLBACK_TEXT;
      guardrail = { passed: false, flags: second.flags };
      ctx.handoff = ctx.handoff || { reason: 'guardrail', summary: `Assistant could not answer safely (${second.flags.join(', ')})`, urgency: 'normal' };
    }
  }
  // Models sometimes narrate a hand-off ("**Requesting a human agent...**") instead of calling the tool.
  const narrated = /^\s*\**\s*\(?requesting (a )?(human|person|team member|agent)[^\n]*$/gim;
  const narratedHandoff = narrated.test(String(text || ''));
  text = String(text || '').replace(narrated, '').trim();
  if (text && !ctx.handoff && (narratedHandoff || PROMISES_PERSON.test(text))) {
    // Never tell a customer a person will reply without actually notifying the team.
    ctx.handoff = { reason: 'ai_promised_person', summary: 'The assistant told the customer a team member will reply', urgency: 'normal' };
    confidence = 'low';
  }
  if (!text && !ctx.handoff) {
    text = FALLBACK_TEXT;
    ctx.handoff = { reason: 'unknown_answer', summary: 'Assistant had no answer', urgency: 'normal' };
    confidence = 'low';
  }
  const final = calls[calls.length - 1] || {};
  return {
    text: String(text).trim(),
    handoff: ctx.handoff,
    knowledgeMiss: ctx.knowledgeMiss,
    bookingDraft: ctx.bookingDraft,
    toolCalls: toolLog,
    sources: dedupeSources(ctx.sources),
    guardrail: { passed: guardrail.passed, flags: guardrail.flags || [] },
    confidence,
    calls,
    model: final.model,
    provider: final.provider,
    latencyMs: Date.now() - started,
  };
}

function dedupeSources(sources) {
  const seen = new Set();
  return sources.filter((source) => {
    const key = `${source.type}:${source.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);
}

async function meter(calls, { company, booking, jobId, feature = 'chat_reply' }) {
  const rows = await Promise.all(calls.map((call) => recordUsage(call, { feature, company: company._id, booking: booking?._id, jobId, promptVersion: PROMPT_VERSION })));
  return rows.filter(Boolean);
}

/**
 * Called by the `chat.reply` job. Returns { handled: true } when the agent
 * answered (or handed off / paused), or { handled: false, reason } so the job
 * sends the away message instead.
 */
async function maybeRunAgent({ booking, company, state, messages, availability, now = new Date(), jobId }) {
  if (!llmUsable(company)) return { handled: false, reason: 'ai_unavailable' };
  const chat = require('./index');
  const settings = company.aiSettings || {};
  if (!(await hasQuota(company._id, company, now))) return { handled: false, reason: 'quota_exceeded' };

  const lastCustomer = [...messages].reverse().find((message) => message.senderRole === 'customer');
  const input = checkInput(lastCustomer?.text);
  if (input.flags.length && lastCustomer?._id) await ChatMessage.updateOne({ _id: lastCustomer._id }, { $set: { flags: input.flags } }).catch(() => {});
  if (input.block) {
    await chat.controlConversation({ booking, type: 'pause' });
    await chat.notifyCompany(company, { title: 'Chat paused for review', message: `${booking.reference}: the AI assistant paused because of abusive language.`, referenceId: booking.reference, link: `/company/chat?booking=${booking._id}` });
    return { handled: true, paused: true };
  }
  if ((state.aiTurnsToday || 0) >= (settings.maxAiTurnsPerDay || 8) && state.aiTurnsResetAt && new Date(state.aiTurnsResetAt) > now) {
    await chat.requestHandoff({ booking, company, reason: 'max_ai_turns', by: 'ai', state });
    return { handled: true, handoff: true };
  }

  const rooms = [`booking:${booking._id}`, `company:${company._id}`];
  emitTo(rooms, 'ai:status', { bookingId: String(booking._id), status: 'typing' });
  let turn;
  try {
    turn = await runAgentTurn({ company, booking, customerId: booking.customer, history: historyToMessages(messages), availability, now });
  } catch (error) {
    emitTo(rooms, 'ai:status', { bookingId: String(booking._id), status: 'error' });
    logger.error({ err: error.message, bookingId: String(booking._id) }, 'AI reply failed');
    return { handled: false, reason: error.name === 'AiDisabledError' ? 'ai_unavailable' : 'provider_error' };
  }
  const usageRows = await meter(turn.calls, { company, booking, jobId });
  if (turn.rateLimited) {
    emitTo(rooms, 'ai:status', { bookingId: String(booking._id), status: 'idle' });
    return { handled: false, reason: 'rate_limited', retryAfterSeconds: turn.retryAfterSeconds };
  }

  // A person may have answered while the model was thinking: never talk over them.
  const humanSince = await ChatMessage.exists({ booking: booking._id, senderRole: 'company', createdAt: { $gt: lastCustomer.createdAt } });
  if (humanSince) {
    emitTo(rooms, 'ai:status', { bookingId: String(booking._id), status: 'idle' });
    return { handled: true, discarded: 'human_replied' };
  }

  let message = null;
  if (turn.text) {
    message = await chat.postMessage({
      booking, company, senderRole: 'ai', text: turn.text, bookingDraft: turn.bookingDraft || undefined,
      aiMeta: {
        kind: 'reply', model: turn.model, provider: turn.provider, promptVersion: PROMPT_VERSION, confidence: turn.confidence,
        toolCalls: turn.toolCalls, sources: turn.sources, guardrail: turn.guardrail, usage: usageRows[0]?._id, latencyMs: turn.latencyMs,
      },
    });
    const fresh = await chat.loadState(booking);
    await chat.applyEvent(fresh, { type: 'ai_message' }, settings, now);
    if (input.language && fresh.language !== input.language) { fresh.language = input.language; await fresh.save(); }
    await countReply(company._id, company, now);
  }
  emitTo(rooms, 'ai:status', { bookingId: String(booking._id), status: 'idle' });

  if (turn.knowledgeMiss) {
    require('../rag/gaps').recordGap({ companyId: company._id, question: lastCustomer.text, query: turn.knowledgeMiss, bookingId: booking._id }).catch(() => {});
  }
  if (turn.handoff) {
    await chat.requestHandoff({ booking, company, reason: turn.handoff.reason, summary: turn.handoff.summary, urgency: turn.handoff.urgency, by: 'ai' });
  } else {
    const fresh = await chat.loadState(booking);
    await chat.broadcastState(fresh, booking, company);
  }
  return { handled: true, sent: message ? 'ai' : null, handoff: Boolean(turn.handoff), flags: input.flags };
}

module.exports = { runAgentTurn, maybeRunAgent, llmUsable, meter, FALLBACK_TEXT };
