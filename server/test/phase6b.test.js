// Phase 6 remaining items: 6.3 learned dispatch ranking, 6.7 trust & quality
// signals, 6.9 pricing hints, 6.10 customer recommendations.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.AI_DIGEST_SCHEDULER = 'false';
process.env.ML_TRAIN_SCHEDULER = 'false';

const dispatchRank = require('../src/ml/dispatchRank');
const trust = require('../src/ml/trustSignals');
const { pricingHints } = require('../src/ml/pricing');
const { recommend, categoryPairs } = require('../src/ml/recommend');

// Deterministic pseudo-random numbers so the synthetic data is the same every run.
function rng(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; }; }

/** Synthetic jobs where workload matters far more than the hand-tuned weights assume. */
function syntheticDispatch(n, seed = 7) {
  const random = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const breakdown = { skillMatchScore: 40 + random() * 60, distanceScore: 10 + random() * 90, workloadScore: [20, 50, 80, 100][Math.floor(random() * 4)], ratingScore: 60 + random() * 40, experienceScore: random() * 100 };
    const p = 1 / (1 + Math.exp(-(-6 + breakdown.workloadScore * 0.08 + breakdown.distanceScore * 0.01)));
    return { breakdown, label: random() < p ? 1 : 0, at: new Date(2026, 0, 1 + i) };
  });
}

test('6.3 outcome labels: finished on time is good; late, 1–2 stars or cancelled after assignment is bad', () => {
  assert.equal(dispatchRank.labelOutcome({ status: 'Completed' }), 1);
  assert.equal(dispatchRank.labelOutcome({ status: 'Paid', rating: 5, actualTravelMin: 20, etaPredictedMin: 20 }), 1);
  assert.equal(dispatchRank.labelOutcome({ status: 'Completed', rating: 2 }), 0);
  assert.equal(dispatchRank.labelOutcome({ status: 'Completed', actualTravelMin: 60, etaPredictedMin: 20 }), 0);
  assert.equal(dispatchRank.labelOutcome({ status: 'Cancelled', cancelledAfterAssign: true }), 0);
  assert.equal(dispatchRank.labelOutcome({ status: 'In Progress' }), null);
});

test('6.3 learned ranking beats the weighted score when outcomes disagree with the weights', () => {
  const report = dispatchRank.evaluate(syntheticDispatch(400));
  assert.ok(report.aucModel > report.aucBaseline, JSON.stringify(report));
  assert.ok(report.maeModel < report.maeBaseline, 'trainAll comparison uses 1 - AUC');
  const { params } = dispatchRank.train(syntheticDispatch(400));
  const busy = dispatchRank.predict(params, { skillMatchScore: 100, distanceScore: 90, workloadScore: 20, ratingScore: 100, experienceScore: 100 });
  const free = dispatchRank.predict(params, { skillMatchScore: 60, distanceScore: 60, workloadScore: 100, ratingScore: 80, experienceScore: 30 });
  assert.ok(free > busy, `free technician ${free} should beat overloaded ${busy}`);
  assert.equal(dispatchRank.train(syntheticDispatch(5)).params, null, 'too few jobs: no model');
  assert.equal(dispatchRank.auc([[1, 1], [0, 0]]), 1);
});

test('6.7 trust rules: bursts, copied text, brand-new accounts, unfinished jobs, self-reviews', () => {
  const id = () => new mongoose.Types.ObjectId();
  const company = { _id: id(), name: 'Burst Plumbing', owner: id() };
  const now = new Date('2026-12-07T10:00:00Z');
  const users = Array.from({ length: 6 }, (_, i) => ({ _id: id(), name: `User ${i}`, createdAt: new Date(now - (i === 0 ? 3600000 : 30 * 86400000)) }));
  const done = { _id: id(), status: 'Completed', reference: 'DST-1' };
  const open = { _id: id(), status: 'Pending', reference: 'DST-2' };
  const reviews = users.map((user, i) => ({ _id: id(), customer: user._id, company: company._id, booking: i === 1 ? open._id : done._id, rating: 5, comment: i < 3 ? 'Best service in town, highly recommended!!' : `Good job number ${i} done well`, createdAt: new Date(now - i * 3600000) }));
  reviews.push({ _id: id(), customer: company.owner, company: company._id, booking: done._id, rating: 5, comment: 'Excellent', createdAt: now });
  const flags = trust.reviewFlags({ reviews, users, companies: [company], bookings: [done, open], now });
  const kinds = new Set(flags.map((item) => item.kind));
  for (const kind of ['review_burst', 'duplicate_review_text', 'new_account_review', 'review_without_finished_job', 'self_review']) assert.ok(kinds.has(kind), `${kind} flagged`);
  assert.ok(flags.every((item) => item.reason && item.severity && item.key.startsWith(`${item.kind}:`)));

  const a = { _id: id(), name: 'A Traders', phone: '0300-1234567', registrationNumber: 'REG 1' };
  const b = { _id: id(), name: 'B Traders', phone: '+92 300 1234567', registrationNumber: 'reg-1' };
  const companyKinds = trust.companyFlags({ companies: [a, b], bookingStats: new Map([[String(a._id), { total: 10, cancelled: 7 }]]) }).map((item) => item.kind);
  assert.ok(companyKinds.includes('shared_phone') && companyKinds.includes('shared_registration') && companyKinds.includes('high_cancellations'));
});

test('6.7 chat rules: copy-pasted spam and asking for payment outside Dastak', () => {
  const id = () => new mongoose.Types.ObjectId();
  const sender = id(); const company = { _id: id(), name: 'Shady Co' };
  const spam = Array.from({ length: 5 }, () => ({ booking: id(), company: company._id, sender, senderRole: 'company', text: 'Visit my website for cheap deals today' }));
  const pay = [{ booking: id(), company: company._id, sender, senderRole: 'company', text: 'Please send the advance payment to my JazzCash 03001234567' }];
  const kinds = trust.chatFlags({ messages: [...spam, ...pay], companies: [company] }).map((item) => item.kind);
  assert.ok(kinds.includes('chat_spam'));
  assert.ok(kinds.includes('off_platform_payment'));
  assert.equal(trust.OFF_PLATFORM.test('Your technician is on the way'), false);
});

test('6.9 pricing hints compare with the same category in the city and never change prices', () => {
  const peers = [1500, 1800, 2000, 2200, 2500].map((price) => ({ name: 'AC service', category: 'AC', kind: 'service', price }));
  const services = [
    { name: 'AC service', category: 'AC', kind: 'service', price: 4000 },
    { name: 'AC general service', category: 'AC', kind: 'service', price: 1000 },
    { name: 'AC gas refill', category: 'AC', kind: 'service', price: 2000 },
    { name: 'Sofa cleaning', category: 'Cleaning', kind: 'service', price: 3000 },
  ];
  const hints = pricingHints(services, peers, [{ service: 'AC service', trend: 'down' }, { service: 'AC general service', trend: 'up' }]);
  const by = Object.fromEntries(hints.map((row) => [row.service, row]));
  assert.equal(by['AC service'].position, 'above');
  assert.match(by['AC service'].hint, /falling/);
  assert.equal(by['AC general service'].position, 'below');
  assert.match(by['AC general service'].hint, /raise/);
  assert.equal(by['AC gas refill'].position, 'in_range');
  assert.equal(by['Sofa cleaning'].position, 'unknown');
  assert.equal(services[0].price, 4000, 'input untouched');
});

test('6.10 recommendations: due again, season, related, then popular in the city', () => {
  const now = new Date('2026-05-10T10:00:00Z');
  const history = [{ service: 'AC general service', category: 'AC', company: 'c1', companyName: 'Cool Co', status: 'Completed', createdAt: new Date('2025-10-01') }];
  const popular = [
    { service: 'Split AC installation', category: 'AC', company: 'c2', companyName: 'Chill', bookings: 12, rating: 4.6 },
    { service: 'Deep cleaning', category: 'Cleaning', company: 'c3', companyName: 'Sparkle', bookings: 9, rating: 4.2 },
    { service: 'Pest control', category: 'Pest', company: 'c4', companyName: 'NoBugs', bookings: 3, rating: 4.0 },
  ];
  const pairs = categoryPairs([{ customer: 'u1', category: 'AC' }, { customer: 'u1', category: 'Pest' }, { customer: 'u2', category: 'AC' }, { customer: 'u2', category: 'Pest' }]);
  const items = recommend({ history, popular, pairs, city: 'Lahore', now });
  const types = items.map((item) => item.type);
  assert.equal(types[0], 'due_again');
  assert.match(items[0].reason, /days ago/);
  assert.ok(types.includes('season'));
  assert.ok(items.some((item) => item.type === 'related' && item.category === 'Pest'));
  assert.ok(items.some((item) => item.type === 'popular' && item.category === 'Cleaning'));
  assert.ok(!items.some((item) => item.type === 'popular' && item.category === 'AC'), 'popular skips what the customer already uses');
  assert.ok(recommend({ history: [], popular, city: 'Lahore', now: new Date('2026-03-01') }).every((item) => item.type === 'popular'), 'a new customer gets the popular list');
});

// ------------------------------------------------------------------ with MongoDB
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_phase6b';
let available = true;
let server;
let base;
const M = {};

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Service', 'Booking', 'Review', 'Technician', 'MlModel', 'TrustFlag']) M[name] = require(`../src/models/${name}`);
  server = require('../src/app').listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

test.after(async () => {
  server?.close();
  if (!available) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const call = async (route, { method = 'GET', body, token } = {}) => {
  const response = await fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json().catch(() => null) };
};

test('end to end: assignment records dispatch features, training runs, trust queue, pricing and recommendations', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const PASSWORD = 'Granite-Harbor-58';
  const hash = await require('../src/utils/passwords').hashPassword(PASSWORD);
  const admin = await M.User.create({ name: 'Super Admin', email: 'admin@p6.test', password: hash, role: 'super-admin' });
  const owner = await M.User.create({ name: 'Owner Person', email: 'owner@p6.test', password: hash, role: 'company' });
  const company = await M.Company.create({ owner: owner._id, name: 'Cool Air Lahore', slug: 'cool-air', email: 'owner@p6.test', city: 'Lahore', phone: '03001112233', approvalStatus: 'approved' });
  owner.company = company._id; await owner.save();
  const rivals = [];
  for (const [i, price] of [1500, 1800, 2000, 2200].entries()) {
    const rivalOwner = await M.User.create({ name: 'Rival Owner', email: `rival${i}@p6.test`, password: hash, role: 'company' });
    rivals.push(await M.Company.create({ owner: rivalOwner._id, name: `Rival ${i}`, slug: `rival-${i}`, email: `rival${i}@p6.test`, city: 'Lahore', phone: i === 0 ? '0300 1112233' : `0300555000${i}`, approvalStatus: 'approved' }));
    await M.Service.create({ company: rivals[i]._id, serviceId: `R${i}`, name: 'AC service', category: 'AC', price, status: 'Active' });
  }
  const service = await M.Service.create({ company: company._id, serviceId: 'S1', name: 'AC service', category: 'AC', price: 4500, status: 'Active', durationMinutes: 60 });
  const tech = await M.Technician.create({ company: company._id, techId: 'T1', name: 'Ali Raza', skills: ['AC'], status: 'Available', rating: 4.8, experienceYears: 5 });
  const customer = await M.User.create({ name: 'Sara Khan', email: 'sara@p6.test', password: hash, role: 'customer', city: 'Lahore' });

  const ownerToken = (await call('/auth/login', { method: 'POST', body: { email: 'owner@p6.test', password: PASSWORD } })).data.token;
  const customerToken = (await call('/auth/login', { method: 'POST', body: { email: 'sara@p6.test', password: PASSWORD } })).data.token;
  const adminToken = (await call('/admin/auth/login', { method: 'POST', body: { email: 'admin@p6.test', password: PASSWORD } })).data.token;

  // 6.3: a real assignment stores the Smart Dispatch sub-scores of the pick.
  const booking = await M.Booking.create({ reference: 'DST-P6-0001', company: company._id, customer: customer._id, service: service._id, customerName: 'Sara Khan', serviceSnapshot: { name: 'AC service', category: 'AC', price: 4500 }, scheduledAt: new Date(), location: 'House 1, Gulberg, Lahore', createdAt: new Date('2025-10-01') });
  const assigned = await call(`/bookings/${booking._id}/assign`, { method: 'POST', token: ownerToken, body: { technicianId: String(tech._id), explanation: 'Best match' } });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.data));
  const stored = await M.Booking.findById(booking._id).lean();
  assert.ok(stored.outcome.dispatchFeatures.skillMatchScore >= 0);
  assert.ok(stored.outcome.dispatchFeatures.heuristicScore > 0);
  const ranking = await call(`/bookings/${booking._id}/recommendations`, { token: ownerToken });
  assert.equal(ranking.status, 200);
  assert.ok('learnedScore' in ranking.data.recommendations[0], 'ranking exposes the learned score (null until a model is active)');

  // Finished jobs with features become dispatch training rows; a model is stored with its report.
  const rows = syntheticDispatch(60, 11);
  await M.Booking.insertMany(rows.map((row, i) => ({ reference: `DST-P6-T${i}`, company: company._id, customerName: 'Synthetic', serviceSnapshot: { name: 'AC service', category: 'AC', price: 1 }, scheduledAt: row.at, location: 'Lahore', status: row.label ? 'Completed' : 'Cancelled', outcome: { dispatchFeatures: row.breakdown, dispatchedAt: row.at } })));
  const reports = await require('../src/ml').trainAll({ minSamples: 1000 });
  assert.equal(reports.dispatch.samples, 60);
  assert.ok(reports.dispatch.aucBaseline != null);
  assert.equal(reports.dispatch.activated, false, 'not enough jobs: heuristic stays');
  assert.ok(await M.MlModel.exists({ name: 'dispatch' }));

  // Mark the old booking finished so it counts for "due again".
  await M.Booking.updateOne({ _id: booking._id }, { $set: { status: 'Completed', createdAt: new Date('2025-10-01') } });

  // 6.7: shared phone number between two businesses shows up for the admin only.
  assert.equal((await call('/admin/trust', { token: ownerToken })).status, 403);
  const queue = await call('/admin/trust', { token: adminToken });
  assert.equal(queue.status, 200);
  const shared = queue.data.flags.find((item) => item.kind === 'shared_phone' && [item.target.id, ...(item.evidence.otherIds || [])].includes(String(company._id)));
  assert.ok(shared, JSON.stringify(queue.data.flags.map((item) => item.kind)));
  assert.equal((await call('/admin/trust/decide', { method: 'POST', token: adminToken, body: { key: 'bad key', decision: 'dismissed' } })).status, 400);
  assert.equal((await call('/admin/trust/decide', { method: 'POST', token: adminToken, body: { key: shared.key, decision: 'dismissed', hideReview: true } })).status, 400, 'only review flags can hide reviews');
  const decided = await call('/admin/trust/decide', { method: 'POST', token: adminToken, body: { key: shared.key, decision: 'dismissed', note: 'Same owner, two branches' } });
  assert.equal(decided.status, 200);
  const after = await call('/admin/trust', { token: adminToken });
  assert.ok(!after.data.flags.some((item) => item.key === shared.key), 'dismissed flags leave the queue');
  assert.ok((await call('/admin/trust?all=1', { token: adminToken })).data.flags.some((item) => item.key === shared.key && item.decision?.decision === 'dismissed'));

  // 6.9: the owner sees the price is above the city's usual range.
  const insights = await call('/insights', { token: ownerToken });
  assert.equal(insights.status, 200, JSON.stringify(insights.data));
  const hint = insights.data.pricing.find((row) => row.service === 'AC service');
  assert.equal(hint.position, 'above');
  assert.equal((await M.Service.findById(service._id).lean()).price, 4500, 'advice only: price unchanged');

  // 6.10: the customer gets "due again" first; companies cannot call it.
  require('../src/controllers/recommendationController')._clearCache();
  const recs = await call('/recommendations', { token: customerToken });
  assert.equal(recs.status, 200, JSON.stringify(recs.data));
  assert.equal(recs.data.items[0].type, 'due_again');
  assert.equal(recs.data.items[0].companyName, 'Cool Air Lahore');
  assert.ok(!JSON.stringify(recs.data).includes('Synthetic'), 'no other customer names');
  assert.equal((await call('/recommendations', { token: ownerToken })).status, 403);
  void admin;
});
