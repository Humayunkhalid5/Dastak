// Phase 6 predictive models: registry, mode and training.
//
// ML_MODE=shadow (default): models predict and the prediction is stored on
//   the booking (outcome.etaShadowMin) for comparison, but the heuristic is
//   what customers and staff see.
// ML_MODE=live: dispatch uses the learned ETA (heuristic stays as fallback).
// ML_MODE=off:  only heuristics.
//
// Models train from the labels the Booking model records automatically
// (`npm run ml:train`, or the daily job). Each training run stores an offline
// report (MAE vs the heuristic on the newest 20% of jobs); a model is only
// marked active when it beats the heuristic.
const eta = require('./eta');
const duration = require('./duration');
const dispatchRank = require('./dispatchRank');
const logger = require('../utils/logger');

const cache = { eta: null, duration: null, dispatch: null, loadedAt: 0 };
const mode = (env = process.env) => (['live', 'off'].includes(env.ML_MODE) ? env.ML_MODE : 'shadow');

async function load() {
  try {
    const MlModel = require('../models/MlModel');
    const [etaModel, durationModel, dispatchModel] = await Promise.all(['eta', 'duration', 'dispatch'].map((name) => MlModel.findOne({ name, active: true }).sort({ trainedAt: -1 }).lean()));
    cache.eta = etaModel; cache.duration = durationModel; cache.dispatch = dispatchModel; cache.loadedAt = Date.now();
  } catch (error) {
    logger.warn({ err: error.message }, 'could not load ML models');
  }
  return cache;
}

function refreshIfStale(maxAgeMs = 3600000) {
  if (Date.now() - cache.loadedAt > maxAgeMs) { cache.loadedAt = Date.now(); load(); }
}

/** ETA for dispatch: { minutes (what to show), shadow (learned, for logging), model }. */
function etaFor({ distanceKm, at = new Date(), city }) {
  refreshIfStale();
  const base = eta.baseline(distanceKm);
  if (mode() === 'off' || !cache.eta) return { minutes: base, shadow: null, model: 'baseline' };
  const learned = eta.predict(cache.eta.params, { distanceKm, at, city });
  return { minutes: mode() === 'live' ? learned.minutes : base, shadow: learned.minutes, model: learned.model };
}

function durationFor({ company, service, technician, plannedMin }) {
  refreshIfStale();
  if (mode() === 'off' || !cache.duration) return { minutes: Number(plannedMin) || 60, model: 'baseline' };
  return duration.predict(cache.duration.params, { company: String(company), service, technician: technician && String(technician), plannedMin });
}

/** 6.3: learned probability (0-100) that an assignment ends well, or null without an active model. */
function dispatchScore(breakdown) {
  refreshIfStale();
  if (mode() === 'off' || !cache.dispatch) return null;
  return dispatchRank.predict(cache.dispatch.params, breakdown);
}

/** Pull labelled jobs from bookings. */
async function trainingData({ since } = {}) {
  const Booking = require('../models/Booking');
  const Service = require('../models/Service');
  const match = { $or: [{ 'outcome.actualTravelMin': { $exists: true } }, { 'outcome.actualDurationMin': { $exists: true } }] };
  if (since) match.createdAt = { $gte: since };
  const rows = await Booking.find(match).select('company service technician serviceSnapshot.name location outcome createdAt').lean();
  const planned = new Map((await Service.find({ _id: { $in: rows.map((row) => row.service).filter(Boolean) } }).select('durationMinutes').lean()).map((s) => [String(s._id), s.durationMinutes]));
  // 6.3: every assignment with recorded sub-scores that has finished (or was cancelled after assignment).
  const assigned = await Booking.find({ 'outcome.dispatchFeatures.skillMatchScore': { $exists: true }, status: { $in: ['Completed', 'Paid', 'Cancelled'] }, ...(since ? { createdAt: { $gte: since } } : {}) })
    .select('status outcome createdAt').lean();
  const Review = require('../models/Review');
  const ratings = new Map((await Review.find({ booking: { $in: assigned.map((row) => row._id) } }).select('booking rating').lean()).map((review) => [String(review.booking), review.rating]));
  const dispatch = assigned.map((row) => ({
    breakdown: row.outcome.dispatchFeatures,
    label: dispatchRank.labelOutcome({ status: row.status, rating: ratings.get(String(row._id)), actualTravelMin: row.outcome.actualTravelMin, etaPredictedMin: row.outcome.etaPredictedMin, cancelledAfterAssign: row.status === 'Cancelled' && Boolean(row.outcome.dispatchedAt) && !row.outcome.noShow }),
    at: new Date(row.outcome.dispatchedAt || row.createdAt),
  })).filter((row) => row.label != null);
  const cityOf = (location) => String(location || '').split(',').map((part) => part.trim()).filter(Boolean).pop() || '';
  return {
    dispatch,
    eta: rows.filter((row) => Number.isFinite(row.outcome?.actualTravelMin) && Number.isFinite(row.outcome?.distanceKm))
      .map((row) => ({ distanceKm: row.outcome.distanceKm, actualTravelMin: row.outcome.actualTravelMin, at: new Date(row.outcome.enRouteAt || row.outcome.dispatchedAt || row.createdAt), city: cityOf(row.location) })),
    duration: rows.filter((row) => Number.isFinite(row.outcome?.actualDurationMin))
      .map((row) => ({ company: String(row.company), service: row.serviceSnapshot?.name, technician: row.technician && String(row.technician), actualDurationMin: row.outcome.actualDurationMin, plannedMin: planned.get(String(row.service)) || 60, at: new Date(row.outcome.completedAt || row.createdAt) })),
  };
}

/** Train, evaluate and (if better than the heuristic) activate. Returns the reports. */
async function trainAll({ minSamples = Number(process.env.ML_MIN_SAMPLES) || 200 } = {}) {
  const MlModel = require('../models/MlModel');
  const data = await trainingData();
  const reports = {};
  for (const [name, module] of [['eta', eta], ['duration', duration], ['dispatch', dispatchRank]]) {
    const samples = data[name];
    const report = { ...module.evaluate(samples), samples: samples.length };
    const better = report.maeModel != null && report.maeBaseline != null && report.maeModel < report.maeBaseline;
    const enough = samples.length >= minSamples;
    report.activated = Boolean(better && enough);
    report.note = !enough ? `Needs ${minSamples} labelled jobs (has ${samples.length}); heuristic stays in use.` : better ? 'Beats the heuristic; activated.' : 'Did not beat the heuristic; not activated.';
    const { params, sampleSize } = module.train(samples);
    if (params) {
      if (report.activated) await MlModel.updateMany({ name, active: true }, { $set: { active: false } });
      await MlModel.create({ name, version: module.VERSION, params, metrics: report, sampleSize, active: report.activated });
    }
    reports[name] = report;
  }
  await load();
  return reports;
}

/** Nightly retrain at 03:00 Pakistan time; one process wins the day via an atomic claim. */
let timer = null;
function startTrainingScheduler() {
  if (timer || process.env.ML_TRAIN_SCHEDULER === 'false' || mode() === 'off') return;
  const { hourOf, dayKey } = require('./features');
  const tick = async () => {
    const now = new Date();
    if (hourOf(now) !== 3) return;
    try {
      const PlatformSetting = require('../models/PlatformSetting');
      const claimed = await PlatformSetting.findOneAndUpdate({ key: 'ml.train', 'value.day': { $ne: dayKey(now) } }, { $set: { value: { day: dayKey(now), at: now } } }, { upsert: true, new: true }).catch((error) => (error.code === 11000 ? null : Promise.reject(error)));
      if (!claimed) return;
      const reports = await trainAll();
      logger.info({ reports }, 'nightly ML training finished');
    } catch (error) { logger.warn({ err: error.message }, 'nightly ML training failed'); }
  };
  load();
  timer = setInterval(tick, 15 * 60000);
  timer.unref?.();
}

module.exports = { mode, load, etaFor, durationFor, dispatchScore, trainingData, trainAll, startTrainingScheduler, _cache: cache };
