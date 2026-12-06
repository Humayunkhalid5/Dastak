// Is a human available to answer this company's chat right now?
// (docs/ai-roadmap/AI_CHAT_AGENT_SPEC.md §3)
//
// Priority: manual status (owner's pill) → presence (open workspace tabs)
// → business hours. Pure apart from the onlineCount you pass in.
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parts(date, timeZone) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(values.year), month: Number(values.month), day: Number(values.day),
    hour: Number(values.hour), minute: Number(values.minute),
    weekday: DAY_NAMES.indexOf(values.weekday),
    dateKey: `${values.year}-${values.month}-${values.day}`,
  };
}

/** Minutes the zone is ahead of UTC at `date`. */
function offsetMinutes(date, timeZone) {
  const p = parts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
}

/** UTC Date for a wall-clock time in `timeZone`. */
function zonedTime(year, month, day, minutes, timeZone) {
  const guess = new Date(Date.UTC(year, month - 1, day, 0, minutes));
  return new Date(guess.getTime() - offsetMinutes(guess, timeZone) * 60000);
}

function toMinutes(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes >= 0 && minutes <= 24 * 60 ? minutes : null;
}

function entryFor(hours, weekday) {
  const entry = (hours || []).find((row) => Number(row.day) === weekday);
  if (!entry || entry.closed) return null;
  const open = toMinutes(entry.open);
  const close = toMinutes(entry.close);
  if (open === null || close === null || open === close) return null;
  return { open, close, overnight: close < open };
}

function isHoliday(settings, dateKey) {
  return (settings.holidays || []).some((holiday) => holiday.date === dateKey);
}

/** Is `now` inside business hours? No hours configured = always open. */
function isOpenAt(settings = {}, now = new Date()) {
  const hours = settings.businessHours || [];
  if (!hours.length) return true;
  const timeZone = settings.timezone || 'Asia/Karachi';
  const local = parts(now, timeZone);
  const minute = local.hour * 60 + local.minute;
  const today = entryFor(hours, local.weekday);
  if (today && !isHoliday(settings, local.dateKey)) {
    if (!today.overnight && minute >= today.open && minute < today.close) return true;
    if (today.overnight && minute >= today.open) return true;
  }
  // Still inside yesterday's overnight shift (e.g. 18:00–02:00)?
  const yesterday = entryFor(hours, (local.weekday + 6) % 7);
  const yesterdayKey = parts(new Date(now.getTime() - 86400000), timeZone).dateKey;
  return Boolean(yesterday?.overnight && minute < yesterday.close && !isHoliday(settings, yesterdayKey));
}

/** Next opening time after `now`, or null when no hours are set. */
function nextOpenAt(settings = {}, now = new Date()) {
  const hours = settings.businessHours || [];
  if (!hours.length) return null;
  const timeZone = settings.timezone || 'Asia/Karachi';
  for (let offset = 0; offset <= 14; offset += 1) {
    const local = parts(new Date(now.getTime() + offset * 86400000), timeZone);
    const entry = entryFor(hours, local.weekday);
    if (!entry || isHoliday(settings, local.dateKey)) continue;
    const at = zonedTime(local.year, local.month, local.day, entry.open, timeZone);
    if (at > now) return at;
  }
  return null;
}

/** "today at 10:00", "tomorrow at 10:00", "Mon at 10:00" in the company's zone. */
function describeOpening(at, settings = {}, now = new Date()) {
  if (!at) return '';
  const timeZone = settings.timezone || 'Asia/Karachi';
  const target = parts(at, timeZone);
  const time = `${String(target.hour).padStart(2, '0')}:${String(target.minute).padStart(2, '0')}`;
  if (target.dateKey === parts(now, timeZone).dateKey) return `today at ${time}`;
  if (target.dateKey === parts(new Date(now.getTime() + 86400000), timeZone).dateKey) return `tomorrow at ${time}`;
  return `${DAY_NAMES[target.weekday]} at ${time}`;
}

/**
 * { available, reason, openNow, nextOpenAt, onlineCount }
 * reason: manual_online | manual_away | manual_busy | online | closed | no_one_online
 */
function resolveAvailability(company, now = new Date(), { onlineCount = 0 } = {}) {
  const settings = company?.aiSettings || {};
  const openNow = isOpenAt(settings, now);
  const base = { openNow, nextOpenAt: openNow ? null : nextOpenAt(settings, now), onlineCount };
  const manual = settings.manualStatus || 'auto';
  if (manual === 'away') return { ...base, available: false, reason: 'manual_away' };
  if (manual === 'busy') return { ...base, available: false, reason: 'manual_busy' };
  if (manual === 'online') return { ...base, available: true, reason: 'manual_online' };
  if (onlineCount > 0) return { ...base, available: true, reason: 'online' };
  if (!openNow) return { ...base, available: false, reason: 'closed' };
  return { ...base, available: false, reason: 'no_one_online' };
}

module.exports = { resolveAvailability, isOpenAt, nextOpenAt, describeOpening, toMinutes, zonedTime, offsetMinutes };
