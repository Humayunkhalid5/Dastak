// Shared feature helpers for Phase 6 models. Times are read in Pakistan time.
const TZ_OFFSET_MIN = 5 * 60; // Asia/Karachi, no DST

function localDate(date) {
  return new Date(new Date(date).getTime() + TZ_OFFSET_MIN * 60000);
}

const hourOf = (date) => localDate(date).getUTCHours();
const weekdayOf = (date) => localDate(date).getUTCDay(); // 0 = Sunday
const monthOf = (date) => localDate(date).getUTCMonth() + 1;

/** Lahore/Karachi rush hours. */
const isPeak = (date) => { const h = hourOf(date); return (h >= 8 && h < 11) || (h >= 17 && h < 21); };

/** AC/cooling demand season in Pakistan. */
const isSummer = (date) => { const m = monthOf(date); return m >= 5 && m <= 8; };

const dayKey = (date) => localDate(date).toISOString().slice(0, 10);

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);
const mae = (pairs) => (pairs.length ? pairs.reduce((sum, [predicted, actual]) => sum + Math.abs(predicted - actual), 0) / pairs.length : null);
const round = (value, digits = 1) => (value == null ? null : Math.round(value * 10 ** digits) / 10 ** digits);

/** Time-based split: train on the oldest share, test on the newest. */
function timeSplit(rows, at = (row) => row.at, trainShare = 0.8) {
  const sorted = [...rows].sort((a, b) => at(a) - at(b));
  const cut = Math.floor(sorted.length * trainShare);
  return { train: sorted.slice(0, cut), test: sorted.slice(cut) };
}

module.exports = { localDate, hourOf, weekdayOf, monthOf, isPeak, isSummer, dayKey, median, mean, mae, round, timeSplit };
