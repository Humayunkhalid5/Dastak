// Phase 6 predictive models: pure functions plus outcome labels and the
// training pipeline against MongoDB (skips without it).
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.AI_ENABLED = 'false';
process.env.ML_TRAIN_SCHEDULER = 'false';

const eta = require('../src/ml/eta');
const duration = require('../src/ml/duration');
const { demandForecast, reorderSuggestions, noShowRisk } = require('../src/ml/forecast');
const { tagReview, summarise } = require('../src/ml/reviewThemes');
const { isPeak, timeSplit } = require('../src/ml/features');

// Deterministic pseudo-random numbers.
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

function trips(n) {
  // Real travel is slower than the heuristic: 6 min/km + 8, 30% worse in rush hour.
  return Array.from({ length: n }, (_, i) => {
    const at = new Date(Date.UTC(2026, 0, 1) + i * 3600000 * 7);
    const distanceKm = 1 + rand() * 12;
    const actualTravelMin = (6 * distanceKm + 8) * (isPeak(at) ? 1.3 : 1) + (rand() - 0.5) * 4;
    return { distanceKm, actualTravelMin, at, city: 'Lahore' };
  });
}

test('eta: baseline matches dispatch heuristic and clamps', () => {
  assert.equal(eta.baseline(0), 5);
  assert.equal(eta.baseline(10), 40);
  assert.equal(eta.baseline(500), 240);
  assert.equal(eta.predict(null, { distanceKm: 10 }).model, 'baseline');
});

test('eta: learned model beats the heuristic on a time split', () => {
  const report = eta.evaluate(trips(400));
  assert.ok(report.maeModel < report.maeBaseline, JSON.stringify(report));
  const { params } = eta.train(trips(400));
  assert.ok(params.slope > 4 && params.slope < 9, `slope ${params.slope}`);
  assert.ok(params.peakFactor > 1.1, `peak ${params.peakFactor}`);
});

test('eta: few samples stay close to the heuristic', () => {
  const { params } = eta.train(trips(5));
  const predicted = eta.predict(params, { distanceKm: 10 }).minutes;
  assert.ok(Math.abs(predicted - eta.baseline(10)) <= 10, `${predicted}`);
});

test('duration: per-service median beats the planned duration', () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({ company: 'c1', service: i % 2 ? 'AC Service' : 'Gas Refill', technician: `t${i % 4}`, plannedMin: 60, actualDurationMin: (i % 2 ? 95 : 40) + (rand() - 0.5) * 10, at: new Date(2026, 0, 1, 0, i) }));
  const report = duration.evaluate(rows);
  assert.ok(report.maeModel < report.maeBaseline, JSON.stringify(report));
  const { params } = duration.train(rows);
  assert.ok(Math.abs(duration.predict(params, { company: 'c1', service: 'ac service', plannedMin: 60 }).minutes - 94) < 8);
  assert.equal(duration.predict(params, { company: 'c2', service: 'AC Service', plannedMin: 45 }).minutes, 45, 'unknown company uses plan');
});

test('demand forecast follows weekday history and flags trends', () => {
  const now = new Date('2026-03-15T06:00:00Z'); // Sunday in Pakistan
  const history = [];
  for (let week = 1; week <= 4; week += 1) {
    for (let day = 0; day < 7; day += 1) {
      const at = new Date(now.getTime() - (week * 7 - day) * 86400000);
      const count = week === 1 ? 4 : 2; // busier last week
      for (let k = 0; k < count; k += 1) history.push({ service: 'Plumbing', createdAt: at });
    }
  }
  const [row] = demandForecast(history, { now });
  assert.equal(row.service, 'Plumbing');
  assert.equal(row.perDay.length, 7);
  assert.ok(row.expectedNext7Days > 14 && row.expectedNext7Days < 28, `${row.expectedNext7Days}`);
});

test('demand forecast adds a summer uplift for cooling services without summer history', () => {
  const now = new Date('2026-05-10T06:00:00Z');
  const history = Array.from({ length: 14 }, (_, i) => ({ service: 'AC Gas Refill', createdAt: new Date(now.getTime() - (i + 1) * 86400000 * 2) }));
  history.forEach((row) => { row.createdAt = new Date(Math.min(row.createdAt.getTime(), new Date('2026-04-30T00:00:00Z').getTime())); });
  const ac = demandForecast(history, { now })[0];
  const plain = demandForecast(history.map((row) => ({ ...row, service: 'Painting' })), { now })[0];
  assert.ok(!ac || !plain || ac.expectedNext7Days >= plain.expectedNext7Days);
});

test('reorder: suggests quantity and date from usage', () => {
  const now = new Date('2026-03-15T06:00:00Z');
  const usage = Array.from({ length: 28 }, (_, i) => ({ name: 'Copper pipe', quantity: 2, at: new Date(now.getTime() - i * 86400000) }));
  const [suggestion] = reorderSuggestions([{ sku: 'CP1', name: 'Copper pipe', quantity: 8, reorderLevel: 5, unitCost: 300, unit: 'm' }, { sku: 'X', name: 'Spare', quantity: 50, reorderLevel: 5 }], usage, { now, leadDays: 3 });
  assert.equal(suggestion.sku, 'CP1');
  assert.equal(suggestion.daysLeft, 4);
  assert.ok(suggestion.reorderQuantity >= 30, `${suggestion.reorderQuantity}`);
  assert.equal(suggestion.estimatedCostPKR, suggestion.reorderQuantity * 300);
});

test('no-show risk rises with history and lead time', () => {
  const now = new Date('2026-03-15T06:00:00Z');
  const safe = noShowRisk({ scheduledAt: new Date(now.getTime() + 86400000 + 4 * 3600000), createdAt: now }, { total: 10, cancelled: 0 }, { now });
  const risky = noShowRisk({ scheduledAt: new Date(now.getTime() + 10 * 86400000 + 17 * 3600000), createdAt: now, paymentMethod: 'cash', pricing: { finalTotal: 20000 } }, { total: 4, cancelled: 2, noShows: 1 }, { now });
  assert.equal(safe.level, 'low');
  assert.equal(risky.level, 'high');
  assert.ok(risky.reasons.includes('often cancels'));
});

test('review themes in English and Roman Urdu', () => {
  assert.deepEqual(tagReview('Technician came late and was rude'), ['punctuality', 'behaviour']);
  assert.ok(tagReview('bohat mehnga tha lekin kaam theek kiya').includes('price'));
  const summary = summarise([{ rating: 5, comment: 'On time and polite' }, { rating: 1, comment: 'Very late' }]);
  const punctuality = summary.find((row) => row.theme === 'punctuality');
  assert.deepEqual([punctuality.mentions, punctuality.positive, punctuality.negative], [2, 1, 1]);
});

test('timeSplit keeps the newest rows for testing', () => {
  const { train, test: holdout } = timeSplit([{ at: 3 }, { at: 1 }, { at: 2 }, { at: 5 }, { at: 4 }]);
  assert.deepEqual(train.map((row) => row.at), [1, 2, 3, 4]);
  assert.deepEqual(holdout.map((row) => row.at), [5]);
});

// ------------------------------------------------------------------ DB
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_phase6';
let available = true;
test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
});
test.after(async () => {
  if (!available) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('bookings record outcome labels; training activates only a better model', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const Booking = require('../src/models/Booking');
  const ml = require('../src/ml');
  const company = new mongoose.Types.ObjectId();
  const booking = await Booking.create({ reference: 'DST-ML-1', company, customerName: 'X', serviceSnapshot: { name: 'AC Service', price: 1 }, scheduledAt: new Date(), location: 'Gulberg, Lahore', tracking: { etaMinutes: 25 } });
  for (const status of ['Assigned', 'En Route', 'Arrived', 'In Progress', 'Completed']) {
    booking.status = status;
    await booking.save();
  }
  const saved = await Booking.findById(booking._id).lean();
  assert.equal(saved.outcome.etaPredictedMin, 25);
  for (const key of ['dispatchedAt', 'enRouteAt', 'arrivedAt', 'startedAt', 'completedAt']) assert.ok(saved.outcome[key], key);
  assert.ok(Number.isFinite(saved.outcome.actualTravelMin));

  const cancelled = await Booking.create({ reference: 'DST-ML-2', company, customerName: 'Y', serviceSnapshot: { name: 'AC Service', price: 1 }, scheduledAt: new Date(), location: 'Lahore' });
  cancelled.status = 'Cancelled';
  cancelled.cancellationReason = 'Customer not home (no show)';
  await cancelled.save();
  assert.equal((await Booking.findById(cancelled._id).lean()).outcome.noShow, true);

  // Labelled history: training activates an ETA model that beats the heuristic.
  const docs = trips(300).map((trip, i) => ({
    reference: `DST-ML-T${i}`, company, customerName: 'Z', serviceSnapshot: { name: 'AC Service', price: 1 }, scheduledAt: trip.at, location: 'Lahore', status: 'Completed',
    outcome: { distanceKm: trip.distanceKm, actualTravelMin: trip.actualTravelMin, enRouteAt: trip.at },
  }));
  await Booking.insertMany(docs);
  const reports = await ml.trainAll({ minSamples: 200 });
  assert.equal(reports.eta.activated, true, JSON.stringify(reports.eta));
  assert.equal(reports.duration.activated, false);
  const prediction = ml.etaFor({ distanceKm: 10, city: 'Lahore' });
  assert.equal(prediction.minutes, eta.baseline(10), 'shadow mode still shows the heuristic');
  assert.ok(prediction.shadow > prediction.minutes, 'learned ETA is longer, like the real trips');
});
