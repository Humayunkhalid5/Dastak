// 6.3 Learned dispatch ranking. Baseline: the fixed weighted score in
// dispatchEngine.scoreTechnician (skill 35%, distance 25%, workload 20%,
// rating 10%, experience 10%). Learned model: logistic regression on the same
// five sub-scores, trained on what actually happened after each assignment:
// a job is a good outcome when it was completed, roughly on time, and not
// rated 1–2 stars. Evaluated by AUC (how well the score separates good from bad
// outcomes) on the newest 20% of jobs; activated only when it beats the
// baseline's AUC.
const { round, timeSplit } = require('./features');

const VERSION = 'dispatch-logistic-v1';
const FEATURES = ['skillMatchScore', 'distanceScore', 'workloadScore', 'ratingScore', 'experienceScore'];
const BASE_WEIGHTS = [0.35, 0.25, 0.2, 0.1, 0.1];

const vector = (breakdown = {}) => FEATURES.map((key) => (Number(breakdown[key]) || 0) / 100);
const baselineScore = (breakdown) => vector(breakdown).reduce((sum, value, index) => sum + value * BASE_WEIGHTS[index], 0) * 100;
const sigmoid = (z) => 1 / (1 + Math.exp(-z));

/**
 * Label one finished job. Returns 1 (good), 0 (bad) or null (not finished or
 * not enough information).
 */
function labelOutcome({ status, rating, actualTravelMin, etaPredictedMin, cancelledAfterAssign }) {
  if (cancelledAfterAssign) return 0;
  if (!['Completed', 'Paid'].includes(status)) return null;
  if (Number.isFinite(rating) && rating <= 2) return 0;
  if (Number.isFinite(actualTravelMin) && Number.isFinite(etaPredictedMin) && actualTravelMin > etaPredictedMin * 1.25 + 5) return 0;
  return 1;
}

/** samples: [{ breakdown, label: 0|1, at }] */
function train(samples, { iterations = 600, rate = 0.5, l2 = 0.01 } = {}) {
  const rows = samples.filter((row) => row.label === 0 || row.label === 1);
  const positives = rows.filter((row) => row.label === 1).length;
  if (rows.length < 10 || positives === 0 || positives === rows.length) return { params: null, sampleSize: rows.length };
  const xs = rows.map((row) => vector(row.breakdown));
  const ys = rows.map((row) => row.label);
  // Start from the hand-tuned weights so a small dataset stays close to them.
  let weights = BASE_WEIGHTS.map((weight) => weight * 4);
  let bias = -1;
  for (let step = 0; step < iterations; step += 1) {
    const gradient = new Array(FEATURES.length).fill(0);
    let gradientBias = 0;
    for (let i = 0; i < xs.length; i += 1) {
      const error = sigmoid(bias + xs[i].reduce((sum, value, k) => sum + value * weights[k], 0)) - ys[i];
      for (let k = 0; k < FEATURES.length; k += 1) gradient[k] += error * xs[i][k];
      gradientBias += error;
    }
    weights = weights.map((weight, k) => weight - rate * (gradient[k] / xs.length + l2 * weight));
    bias -= rate * (gradientBias / xs.length);
  }
  return { params: { weights: weights.map((weight) => round(weight, 4)), bias: round(bias, 4), features: FEATURES, n: rows.length }, sampleSize: rows.length };
}

/** Probability (0–100) that assigning this technician ends well. */
function predict(params, breakdown) {
  if (!params) return null;
  const x = vector(breakdown);
  return round(sigmoid(params.bias + x.reduce((sum, value, k) => sum + value * params.weights[k], 0)) * 100, 1);
}

/** Area under the ROC curve: chance a random good job scores above a random bad one. */
function auc(pairs) {
  const good = pairs.filter(([, label]) => label === 1).map(([score]) => score);
  const bad = pairs.filter(([, label]) => label === 0).map(([score]) => score);
  if (!good.length || !bad.length) return null;
  let wins = 0;
  for (const g of good) for (const b of bad) wins += g > b ? 1 : g === b ? 0.5 : 0;
  return wins / (good.length * bad.length);
}

function evaluate(samples) {
  const usable = samples.filter((row) => row.label === 0 || row.label === 1);
  const { train: older, test: newer } = timeSplit(usable);
  const { params } = train(older);
  const aucBaseline = auc(newer.map((row) => [baselineScore(row.breakdown), row.label]));
  const aucModel = params ? auc(newer.map((row) => [predict(params, row.breakdown), row.label])) : null;
  return {
    model: VERSION, trainSize: older.length, testSize: newer.length,
    aucBaseline: round(aucBaseline, 3), aucModel: round(aucModel, 3),
    // trainAll compares maeModel < maeBaseline; for AUC higher is better.
    maeBaseline: aucBaseline == null ? null : round(1 - aucBaseline, 3),
    maeModel: aucModel == null ? null : round(1 - aucModel, 3),
  };
}

module.exports = { VERSION, FEATURES, labelOutcome, baselineScore, train, predict, auc, evaluate };
