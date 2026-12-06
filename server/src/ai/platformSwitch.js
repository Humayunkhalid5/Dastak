// Runtime AI pause for the whole platform, set by the Super Admin (Phase 5.5).
// AI_ENABLED in the environment stays the hard kill switch; this pause works
// on top of it without a restart. Every process re-reads it every 15 seconds.
const PlatformSetting = require('../models/PlatformSetting');
const logger = require('../utils/logger');

let state = { paused: false, reason: '', at: null };
let timer = null;

function isPaused() {
  return state.paused === true;
}

function current() {
  return { ...state };
}

async function refresh() {
  try {
    const doc = await PlatformSetting.findOne({ key: 'ai' }).lean();
    state = { paused: Boolean(doc?.value?.paused), reason: doc?.value?.reason || '', at: doc?.value?.at || null };
  } catch (error) {
    logger.warn({ err: error.message }, 'could not read the platform AI switch');
  }
  return current();
}

async function setPaused(paused, { reason = '', userId } = {}) {
  const value = { paused: Boolean(paused), reason: String(reason || '').slice(0, 300), at: new Date() };
  await PlatformSetting.findOneAndUpdate({ key: 'ai' }, { $set: { value, updatedBy: userId } }, { upsert: true });
  state = value;
  return current();
}

function startRefresher(everyMs = 15000) {
  if (timer) return;
  refresh();
  timer = setInterval(refresh, everyMs);
  timer.unref?.();
}

/** Is AI allowed for this company right now (platform pause, company suspension)? */
function companyAiAllowed(company) {
  return !isPaused() && !company?.plan?.aiSuspended;
}

module.exports = { isPaused, current, refresh, setPaused, startRefresher, companyAiAllowed, _set: (value) => { state = { ...state, ...value }; } };
