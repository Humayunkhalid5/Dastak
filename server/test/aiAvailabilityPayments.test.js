// The chat assistant answers for the business only when the team cannot:
// staff online -> quiet; staff busy or nobody online -> it answers; and for
// payment questions it repeats what Dastak knows, never confirming a payment
// itself. The model is stubbed: these tests check the decisions and the facts
// it is given. DB tests skip when MongoDB is not running.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_ai_presence';
let available = true;
const fx = {};
const M = {};
const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };
let n = 0;

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Booking', 'ChatMessage', 'AiConversationState', 'Technician']) M[name] = require(`../src/models/${name}`);
  const owner = await M.User.create({ name: 'Owner', email: 'owner@presence.test', password: 'x'.repeat(20), role: 'company' });
  const company = await M.Company.create({
    owner: owner._id, name: 'Busy Bee Plumbing', slug: 'busy-bee-plumbing', email: 'b@presence.test', city: 'Lahore', approvalStatus: 'approved',
    aiSettings: { enabled: true, mode: 'when_unavailable', consentAt: new Date(), timezone: 'Asia/Karachi', businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '00:00', close: '23:59' })) },
  });
  owner.company = company._id; await owner.save();
  const customer = await M.User.create({ name: 'Sara', email: 'sara@presence.test', password: 'x'.repeat(20), role: 'customer' });
  Object.assign(fx, { owner, company, customer });
});

test.after(async () => {
  if (!available) return;
  require('../src/realtime/presence').resetForTests();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function bookingWith(raast) {
  n += 1;
  return M.Booking.create({
    reference: `DST-AIP-${n}`, company: fx.company._id, customer: fx.customer._id, customerName: 'Sara',
    serviceSnapshot: { name: 'Pipe repair', category: 'Plumbing', price: 1500 }, pricing: { finalTotal: 1627.5 },
    scheduledAt: new Date(Date.now() + 86_400_000), location: 'Lahore', paymentMethod: 'raast', ...(raast ? { raast } : {}),
  });
}
const ask = (booking, text, at) => M.ChatMessage.create({ booking: booking._id, company: fx.company._id, customer: fx.customer._id, sender: fx.customer._id, senderRole: 'customer', text, createdAt: at, updatedAt: at });
const setStatus = (manualStatus) => M.Company.updateOne({ _id: fx.company._id }, { $set: { 'aiSettings.manualStatus': manualStatus } });

/** Run the reply job with a stub model that records what it was given. */
async function reply(booking, { now = new Date(), online = false } = {}) {
  const presence = require('../src/realtime/presence');
  const { processReplyJob } = require('../src/ai/chatAgent');
  presence.resetForTests();
  if (online) await presence.touch(fx.company._id, 'staff-socket', Date.now());
  const seen = {};
  const runAgent = async ({ availability }) => { seen.availability = availability; return { handled: true, sent: 'ai' }; };
  const result = await processReplyJob({ id: `aip-${Math.random()}`, data: { bookingId: String(booking._id) } }, { now, runAgent });
  presence.resetForTests();
  return { result, seen };
}

test('staff online and available: the assistant stays quiet', async (t) => {
  if (skip(t)) return;
  await setStatus('auto');
  const booking = await bookingWith();
  const now = new Date();
  await ask(booking, 'Is anyone there?', new Date(now.getTime() - 90_000));
  const { result, seen } = await reply(booking, { now, online: true });
  assert.equal(result.skipped, 'team_available');
  assert.equal(seen.availability, undefined, 'model not called');
});

test('staff online but marked Busy: the assistant answers and says the team is busy', async (t) => {
  if (skip(t)) return;
  await setStatus('busy');
  const booking = await bookingWith();
  const now = new Date();
  await ask(booking, 'How much is a pipe repair?', new Date(now.getTime() - 90_000));
  const { result, seen } = await reply(booking, { now, online: true });
  assert.equal(result.sent, 'ai');
  assert.equal(seen.availability.reason, 'manual_busy');
  const { situationNote } = require('../src/ai/chatAgent/prompt');
  const company = await M.Company.findById(fx.company._id).lean();
  assert.match(situationNote(company, seen.availability, now), /busy with other customers/);
  const { awayText } = require('../src/ai/chatAgent');
  assert.match(awayText(company, seen.availability, now), /busy with other customers/, 'fallback text when the AI is out of quota');
});

test('business open, nobody at the chat: the assistant answers', async (t) => {
  if (skip(t)) return;
  await setStatus('auto');
  const booking = await bookingWith();
  const now = new Date();
  await ask(booking, 'Kya aap aaj aa sakte hain?', new Date(now.getTime() - 90_000));
  const { result, seen } = await reply(booking, { now, online: false });
  assert.equal(result.sent, 'ai');
  assert.equal(seen.availability.reason, 'no_one_online');
  const { situationNote } = require('../src/ai/chatAgent/prompt');
  assert.match(situationNote(await M.Company.findById(fx.company._id).lean(), seen.availability, now), /no one from the team is at the chat/);
});

test('staff marked Away: the assistant answers even with the workspace open', async (t) => {
  if (skip(t)) return;
  await setStatus('away');
  const booking = await bookingWith();
  const now = new Date();
  await ask(booking, 'Hello?', new Date(now.getTime() - 90_000));
  const { result, seen } = await reply(booking, { now, online: true });
  assert.equal(result.sent, 'ai');
  assert.equal(seen.availability.reason, 'manual_away');
  await setStatus('auto');
});

test('payment questions: the booking tool gives the payment state, never bank details', async (t) => {
  if (skip(t)) return;
  const { getBookingStatus, getMyBookings } = require('../src/ai/chatAgent/tools/bookings');
  const company = await M.Company.findById(fx.company._id).lean();
  const ctx = (booking) => ({ company, customerId: fx.customer._id, booking, sources: [] });

  const unpaid = await bookingWith({ state: 'PENDING_PAYMENT', baseAmount: 1627.5, payableAmount: 1627.83, qrPayload: '000201...PK00SECRETIBAN', expiresAt: new Date(Date.now() + 20 * 60_000) });
  const open = await getBookingStatus.handler(ctx(unpaid), {});
  assert.equal(open.payment.state, 'PENDING_PAYMENT');
  assert.equal(open.payment.amountToSendPKR, 1627.83);
  assert.match(open.payment.meaning, /booking page/);
  assert.ok(!JSON.stringify(open).includes('SECRETIBAN'), 'no QR / bank details reach the model');

  const checking = await bookingWith({ state: 'AWAITING_VERIFICATION', payableAmount: 1627.12 });
  assert.match((await getBookingStatus.handler(ctx(checking), {})).payment.meaning, /being checked/);

  const paid = await bookingWith({ state: 'SERVICE_DELIVERED', payableAmount: 1627.44 });
  const done = await getBookingStatus.handler(ctx(paid), { reference: paid.reference });
  assert.equal(done.payment.meaning, 'Paid and confirmed.');
  assert.equal(done.payment.amountToSendPKR, undefined);

  const exempt = await bookingWith({ state: 'EXEMPT' });
  assert.equal((await getBookingStatus.handler(ctx(exempt), { reference: exempt.reference })).payment, undefined);

  const list = await getMyBookings.handler(ctx(unpaid), {});
  assert.ok(list.bookings.some((row) => row.payment?.state === 'PENDING_PAYMENT'));

  const { buildSystemPrompt } = require('../src/ai/chatAgent/prompt');
  const prompt = buildSystemPrompt(company);
  assert.match(prompt, /never say a payment is received unless/);
  assert.match(prompt, /never give bank account numbers/);
});
