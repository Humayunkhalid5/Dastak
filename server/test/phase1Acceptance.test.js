// Phase 1 acceptance criteria (docs/ai-roadmap/phases/PHASE-1-chat-foundations.md),
// with AI switched off so only the "never silent" foundations are tested.
//  1. Hours 10:00–22:00, customer writes at 23:00 → away message naming the
//     opening time, once per closed period.
//  2. Workspace open (presence online) → no away message.
//  3. "Talk to a person" → company notification + Needs-you state.
//  Plus: customer view hides AI internals, unread roles, public company data.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.AI_ENABLED = 'false';
process.env.EMBEDDING_PROVIDER = 'hash';
process.env.AI_DIGEST_SCHEDULER = 'false';
process.env.ML_TRAIN_SCHEDULER = 'false';

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_phase1';
let available = true;
let M = {};
let fx = {};
const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };
const pkt = (iso) => new Date(`${iso}+05:00`); // Pakistan local time
// Test nights sit a month ahead of today, so messages the system writes with the real
// clock never land after them (fixed dates broke once the real date passed them).
const DAY = (offset) => new Date(Date.now() + (30 + offset) * 86_400_000).toISOString().slice(0, 10);
const D0 = DAY(0), D1 = DAY(1), D2 = DAY(2);
let n = 0;

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Booking', 'ChatMessage', 'AiConversationState', 'Notification']) M[name] = require(`../src/models/${name}`);
  const owner = await M.User.create({ name: 'Owner', email: 'owner@p1.test', password: 'x'.repeat(20), role: 'company' });
  const company = await M.Company.create({
    owner: owner._id, name: 'Phase One Plumbing', slug: 'phase-one-plumbing', email: 'p1@p1.test', city: 'Lahore', approvalStatus: 'approved',
    aiSettings: { enabled: true, mode: 'when_unavailable', consentAt: new Date(), timezone: 'Asia/Karachi', businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '22:00' })) },
  });
  owner.company = company._id; await owner.save();
  const customer = await M.User.create({ name: 'Sara', email: 'sara@p1.test', password: 'x'.repeat(20), role: 'customer' });
  fx = { owner, company, customer };
});

test.after(async () => {
  if (!available) return;
  require('../src/realtime/presence').resetForTests();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function conversation() {
  n += 1;
  return M.Booking.create({ reference: `DST-P1-${n}`, company: fx.company._id, customer: fx.customer._id, customerName: 'Sara', serviceSnapshot: { name: 'General company inquiry', category: 'Inquiry', price: 0 }, scheduledAt: new Date(), location: 'Lahore' });
}
async function customerSays(booking, text, at) {
  return M.ChatMessage.create({ booking: booking._id, company: fx.company._id, customer: fx.customer._id, sender: fx.customer._id, senderRole: 'customer', text, createdAt: at, updatedAt: at });
}
const away = (booking) => M.ChatMessage.find({ booking: booking._id, senderRole: 'system', 'aiMeta.kind': 'away' }).lean();

test('1. message at 23:00 gets one away message that names the 10:00 opening', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await conversation();
  await customerSays(booking, 'Pipe leak, can someone come?', pkt(`${D0}T23:00:00`));
  const result = await processReplyJob({ id: 'p1-a', data: { bookingId: String(booking._id) } }, { now: pkt(`${D0}T23:01:30`) });
  assert.equal(result.sent, 'away', JSON.stringify(result));
  const [notice] = await away(booking);
  assert.match(notice.text, /tomorrow at 10:00/);
  assert.match(notice.text, /Phase One Plumbing is closed/);

  // Same night, 05:00: still the same closed period → no second notice.
  await customerSays(booking, 'Hello?', pkt(`${D1}T05:00:00`));
  const again = await processReplyJob({ id: 'p1-b', data: { bookingId: String(booking._id) } }, { now: pkt(`${D1}T05:01:30`) });
  assert.equal(again.skipped, 'away_already_sent');
  assert.equal((await away(booking)).length, 1);

  // Next night (after the shop opened and closed again) → a new notice.
  await customerSays(booking, 'Still waiting', pkt(`${D1}T22:30:00`));
  const nextNight = await processReplyJob({ id: 'p1-c', data: { bookingId: String(booking._id) } }, { now: pkt(`${D1}T22:31:30`) });
  assert.equal(nextNight.sent, 'away');
  assert.equal((await away(booking)).length, 2);
});

test('2. with the workspace open (presence online) no away message is sent', async (t) => {
  if (skip(t)) return;
  const presence = require('../src/realtime/presence');
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await conversation();
  const now = pkt(`${D0}T23:10:00`);
  await customerSays(booking, 'Anyone there?', new Date(now.getTime() - 90000));
  await presence.touch(fx.company._id, 'socket-1', now.getTime());
  const original = Date.now;
  Date.now = () => now.getTime(); // presence expiry is checked against the clock
  try {
    const result = await processReplyJob({ id: 'p1-d', data: { bookingId: String(booking._id) } }, { now });
    assert.equal(result.skipped, 'team_available');
  } finally { Date.now = original; }
  assert.equal((await away(booking)).length, 0);
  presence.resetForTests();
});

test('a free-tier rate limit retries once, then falls back to the away message', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await conversation();
  const now = pkt(`${D2}T23:40:00`);
  await customerSays(booking, 'Price?', new Date(now.getTime() - 90000));
  const limited = async () => ({ handled: false, reason: 'rate_limited', retryAfterSeconds: 20 });
  const first = await processReplyJob({ id: 'p1-r1', data: { bookingId: String(booking._id) } }, { now, runAgent: limited });
  assert.equal(first.skipped, 'rate_limited_retry');
  assert.equal(first.delaySeconds, 20);
  assert.equal((await away(booking)).length, 0, 'no away message before the retry');
  const second = await processReplyJob({ id: 'p1-r2', data: { bookingId: String(booking._id), rateRetry: 1 } }, { now, runAgent: limited });
  assert.equal(second.sent, 'away');
  assert.equal(second.reason, 'rate_limited');
});

test('a staff reply before the job runs keeps the system quiet', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await conversation();
  await customerSays(booking, 'Hi', pkt(`${D0}T23:20:00`));
  await M.ChatMessage.create({ booking: booking._id, company: fx.company._id, customer: fx.customer._id, sender: fx.owner._id, senderRole: 'company', text: 'Hi Sara!', createdAt: pkt(`${D0}T23:20:30`) });
  const result = await processReplyJob({ id: 'p1-e', data: { bookingId: String(booking._id) } }, { now: pkt(`${D0}T23:21:30`) });
  assert.equal(result.skipped, 'already_answered');
});

test('3. "Talk to a person" notifies the company and marks the chat Needs you', async (t) => {
  if (skip(t)) return;
  const aiChat = require('../src/ai/chatAgent');
  const booking = await conversation();
  await customerSays(booking, 'I want a person', new Date());
  const state = await aiChat.requestHandoff({ booking, reason: 'customer_request', by: 'customer' });
  assert.equal(state.mode, 'handoff_pending');
  const note = await M.Notification.findOne({ recipientCompany: fx.company._id, type: 'ai', referenceId: booking.reference }).lean();
  assert.ok(note, 'company bell shows the handoff');
  const view = await aiChat.stateView(state, fx.company, 'customer');
  assert.equal(view.banner, 'waiting_for_person');
  assert.equal(view.bookingId, String(booking._id));
});

test('customer view hides AI internals; unread roles include ai and system', (t) => {
  if (skip(t)) return;
  const { forViewer } = require('../src/ai/chatAgent');
  const message = { text: 'x', senderRole: 'ai', aiMeta: { model: 'm' }, feedback: { rating: 'down' }, flags: ['pii_card'] };
  const customerView = forViewer(message, 'customer');
  assert.equal(customerView.aiMeta, undefined);
  assert.equal(customerView.feedback, undefined);
  assert.equal(customerView.flags, undefined);
  assert.equal(forViewer(message, 'company').aiMeta.model, 'm');
  assert.deepEqual(M.ChatMessage.unreadRolesFor('customer'), ['company', 'ai', 'system']);
  assert.deepEqual(M.ChatMessage.unreadRolesFor('company'), ['customer']);
});

test('public company data never includes AI settings, plan or WhatsApp id', async (t) => {
  if (skip(t)) return;
  const app = require('../src/app');
  await M.Company.updateOne({ _id: fx.company._id }, { $set: { whatsapp: { phoneNumberId: '555000111', enabled: true }, 'plan.tier': 'pro' } });
  const server = app.listen(0);
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/companies/${fx.company.slug}`);
    const body = await response.text();
    assert.equal(response.status, 200, body.slice(0, 200));
    for (const secret of ['aiSettings', 'awayMessage', 'handoffTopics', '555000111', '"plan"', 'whatsapp']) assert.ok(!body.includes(secret), `leaked ${secret}`);
  } finally { server.close(); }
});
