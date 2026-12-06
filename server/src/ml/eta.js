// 6.1 ETA prediction. Baseline: distanceKm * 3.5 + 5 (dispatchEngine).
// Learned model: least-squares line on real travel times, with a rush-hour
// factor and a per-city offset, shrunk toward the baseline while data is
// scarce (weight n / (n + 50)), so it can never be wildly off on day one.
const { isPeak, mae, round, timeSplit } = require('./features');

const VERSION = 'eta-linear-v1';
const clamp = (value) => Math.min(Math.max(Math.round(value), 5), 240);
const baseline = (distanceKm) => clamp(Number(distanceKm || 0) * 3.5 + 5);

function fitLine(points) {
  const n = points.length;
  if (n < 2) return null;
  const mx = points.reduce((sum, [x]) => sum + x, 0) / n;
  const my = points.reduce((sum, [, y]) => sum + y, 0) / n;
  let sxx = 0; let sxy = 0;
  for (const [x, y] of points) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); }
  const slope = sxx > 0 ? sxy / sxx : 3.5;
  return { slope: Math.min(Math.max(slope, 0.5), 15), intercept: Math.min(Math.max(my - (sxx > 0 ? sxy / sxx : 3.5) * mx, 0), 60) };
}

/** samples: [{ distanceKm, actualTravelMin, at, city }] */
function train(samples) {
  const rows = samples.filter((row) => Number.isFinite(row.distanceKm) && Number.isFinite(row.actualTravelMin) && row.actualTravelMin > 0);
  const line = fitLine(rows.map((row) => [row.distanceKm, row.actualTravelMin]));
  if (!line) return { params: null, sampleSize: rows.length };
  const ratio = (subset) => {
    const pairs = subset.map((row) => row.actualTravelMin / Math.max(1, line.intercept + line.slope * row.distanceKm));
    return pairs.length >= 5 ? pairs.reduce((a, b) => a + b, 0) / pairs.length : 1;
  };
  const peak = rows.filter((row) => isPeak(row.at));
  const offPeak = rows.filter((row) => !isPeak(row.at));
  const peakFactor = Math.min(Math.max(ratio(peak) / Math.max(0.5, ratio(offPeak)), 0.8), 2);
  const cities = {};
  for (const city of new Set(rows.map((row) => row.city).filter(Boolean))) {
    const subset = rows.filter((row) => row.city === city);
    if (subset.length >= 10) cities[city] = Math.min(Math.max(ratio(subset), 0.6), 1.8);
  }
  return { params: { ...line, peakFactor, cities, n: rows.length }, sampleSize: rows.length };
}

function predict(params, { distanceKm, at = new Date(), city } = {}) {
  const base = baseline(distanceKm);
  if (!params) return { minutes: base, model: 'baseline' };
  let learned = params.intercept + params.slope * Number(distanceKm || 0);
  if (isPeak(at)) learned *= params.peakFactor || 1;
  if (city && params.cities?.[city]) learned *= params.cities[city];
  const weight = params.n / (params.n + 50);
  return { minutes: clamp(base + weight * (learned - base)), model: VERSION };
}

/** Offline report: baseline vs model on the newest 20% of trips. */
function evaluate(samples) {
  const usable = samples.filter((row) => Number.isFinite(row.distanceKm) && Number.isFinite(row.actualTravelMin));
  const { train: older, test: newer } = timeSplit(usable);
  const { params } = train(older);
  return {
    model: VERSION, trainSize: older.length, testSize: newer.length,
    maeBaseline: round(mae(newer.map((row) => [baseline(row.distanceKm), row.actualTravelMin]))),
    maeModel: round(mae(newer.map((row) => [predict(params, row).minutes, row.actualTravelMin]))),
  };
}

module.exports = { VERSION, baseline, train, predict, evaluate };
