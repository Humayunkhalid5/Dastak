// Conversation state machine (pure; see docs/ai-roadmap/AI_CHAT_AGENT_SPEC.md §5).
//
//   nextState(state, event, settings, now) -> new state object (input untouched)
//
// Events:
//   { type: 'customer_message' }
//   { type: 'human_message', userId }
//   { type: 'ai_message' }
//   { type: 'request_human', reason, summary, urgency }   (customer button, AI tool, guardrail)
//   { type: 'resolve_handoff', userId }                   (staff: "let AI continue")
//   { type: 'pause', userId } / { type: 'resume', userId }
//   { type: 'close' }                                     (booking paid / cancelled)
const MODES = ['idle', 'ai', 'human', 'handoff_pending', 'paused'];
const DAY_MS = 24 * 60 * 60 * 1000;

function clone(state = {}) {
  return { mode: 'idle', aiTurnsToday: 0, ...state, handoff: state.handoff ? { ...state.handoff } : undefined };
}

/** Human control has lapsed? Then the conversation is evaluated as idle again. */
function humanActive(state, now) {
  return state.mode === 'human' && state.humanActiveUntil && new Date(state.humanActiveUntil) > now;
}

/** Effective mode right now (expired human control reads as idle). */
function effectiveMode(state, now = new Date()) {
  if (state?.mode === 'human' && !humanActive(state, now)) return 'idle';
  return MODES.includes(state?.mode) ? state.mode : 'idle';
}

function resetTurnsIfNeeded(next, now) {
  if (!next.aiTurnsResetAt || new Date(next.aiTurnsResetAt) <= now) {
    next.aiTurnsToday = 0;
    next.aiTurnsResetAt = new Date(now.getTime() + DAY_MS);
  }
}

function nextState(state, event, settings = {}, now = new Date()) {
  const next = clone(state);
  const takeoverMs = (settings.takeoverMinutes || 30) * 60 * 1000;
  const maxTurns = settings.maxAiTurnsPerDay || 8;
  const current = effectiveMode(next, now);

  switch (event.type) {
    case 'customer_message':
      next.lastCustomerMessageAt = now;
      if (current === 'idle' && next.mode === 'human') next.mode = 'idle'; // takeover expired
      return next;

    case 'human_message':
      next.lastHumanMessageAt = now;
      next.humanActiveUntil = new Date(now.getTime() + takeoverMs);
      if (next.mode !== 'paused') next.mode = 'human';
      if (next.handoff && !next.handoff.resolvedAt) {
        next.handoff.resolvedAt = now;
        next.handoff.resolvedBy = event.userId;
      }
      return next;

    case 'ai_message':
      if (current === 'paused' || current === 'human') return next; // should not happen; ignore
      resetTurnsIfNeeded(next, now);
      next.aiTurnsToday += 1;
      next.lastAiMessageAt = now;
      if (current !== 'handoff_pending') next.mode = 'ai';
      if (next.aiTurnsToday >= maxTurns && current !== 'handoff_pending') {
        next.mode = 'handoff_pending';
        next.handoff = { reason: 'max_ai_turns', summary: '', urgency: 'normal', at: now };
      }
      return next;

    case 'request_human':
      if (current === 'paused') return next;
      next.mode = 'handoff_pending';
      next.handoff = { reason: event.reason || 'customer_request', summary: event.summary || '', urgency: event.urgency || 'normal', at: now };
      return next;

    case 'resolve_handoff':
      if (next.handoff && !next.handoff.resolvedAt) {
        next.handoff.resolvedAt = now;
        next.handoff.resolvedBy = event.userId;
      }
      if (current === 'handoff_pending') {
        next.mode = 'idle';
        next.aiTurnsToday = 0;
      }
      return next;

    case 'pause':
      next.mode = 'paused';
      next.pausedBy = event.userId;
      next.pausedAt = now;
      return next;

    case 'resume':
      next.mode = 'idle';
      next.humanActiveUntil = null;
      next.pausedBy = null;
      next.pausedAt = null;
      next.aiTurnsToday = 0;
      return next;

    case 'close':
      if (next.mode !== 'paused') next.mode = 'idle';
      return next;

    default:
      throw new Error(`Unknown conversation event "${event.type}"`);
  }
}

/** May the AI (or the away message) speak in this state? */
function aiMaySpeak(state, now = new Date()) {
  const mode = effectiveMode(state, now);
  return mode === 'idle' || mode === 'ai';
}

module.exports = { MODES, nextState, effectiveMode, aiMaySpeak, humanActive };
