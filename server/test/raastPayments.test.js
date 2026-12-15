// Free Raast booking payments: QR, unique amounts, bank-alert webhook, human-first
// then AI verification, the permanent ledger, live events and the exempt account.
// DB tests skip when MongoDB is not running.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret-123';
process.env.HUMAN_REVIEW_TIMEOUT_SECONDS = '120';
process.env.STATIC_RAAST_QR_PAYLOAD = '';
process.env.MERCHANT_RAAST_ID = '03001234567';
process.env.MERCHANT_IBAN = ''; // the test QR, whatever the local server/.env holds

const raast = require('../src/payments/raast');

test('TID rules: empty, made-up and reused-looking TIDs are refused', () => {
  const { tidProblem, normalizeTid } = require('../src/payments/tid');
  for (const fake of ['', 'x', 'abcde', 'hello world', '------', '111111', '123456', '987654', '<script>', 'AB--1234', 'A'.repeat(36)]) {
    assert.ok(tidProblem(fake), `${JSON.stringify(fake)} should be refused`);
  }
  for (const real of ['31234567890', '984726152', '7788990011', 'ABC12345', 'FT24350ABCD1', 'TID-2024-0012']) {
    assert.equal(tidProblem(real), '', `${real} should be accepted`);
  }
  assert.equal(normalizeTid(' ft 2435 0abcd1 '), 'FT24350ABCD1');
});

test('CRC16 matches the EMVCo check value and the dynamic QR carries the amount', () => {
  assert.equal(raast.crc16('123456789'), '29B1'); // CRC-16/CCITT-FALSE reference value
  const staticQr = raast.demoStaticPayload({ MERCHANT_RAAST_ID: '03001234567', MERCHANT_ACCOUNT_TITLE: 'Test' });
  assert.match(staticQr, /^000201010211/);
  const dynamic = raast.dynamicPayload(staticQr, 1500.43);
  assert.match(dynamic, /^000201010212/, 'static 11 becomes dynamic 12');
  assert.ok(dynamic.includes('54071500.43'), 'tag 54 with the exact amount');
  const body = dynamic.slice(0, -4);
  assert.equal(dynamic.slice(-4), raast.crc16(body), 'CRC recalculated');
  // Re-pricing an already dynamic QR replaces tag 54 instead of adding a second one.
  const again = raast.dynamicPayload(dynamic, 99.01);
  assert.equal((again.match(/5405/g) || []).length, 1);
  assert.ok(!again.includes('1500.43'));
  assert.throws(() => raast.dynamicPayload(staticQr, 0));
});

test('Raast P2P wallet QR (Easypaisa): amount in tag 05, expiry in tag 07, CRC in tag 10', () => {
  const wallet = '0002020102110202000424PK71TMFB000000007779946110046EB9'; // static "receive money" QR
  assert.equal(raast.crc16(wallet.slice(0, -4)), '6EB9', 'the wallet app checksum matches ours');
  assert.equal(raast.p2pIban(wallet), 'PK71TMFB0000000077799461');
  const dynamic = raast.dynamicPayload(wallet, 2713.57, { expiresAt: new Date('2026-12-08T16:30:00Z') });
  assert.equal(dynamic, '0002020102120202000424PK71TMFB000000007779946105072713.57071208122026213010046CD5');
  assert.equal(raast.crc16(dynamic.slice(0, -4)), dynamic.slice(-4));
  const again = raast.dynamicPayload(dynamic, 99.01);
  assert.ok(again.includes('050599.01') && !again.includes('2713.57') && !again.includes('0712'), 'old amount and expiry replaced');
  assert.throws(() => raast.dynamicPayload('00020201021110046EB9', 10), /IBAN/);
});

test('a real IBAN alone gives a scannable Raast QR; placeholders stay a test QR', () => {
  const wallet = '0002020102110202000424PK71TMFB000000007779946110046EB9';
  assert.equal(raast.validIban('PK71 TMFB 0000 0000 7779 9461'), 'PK71TMFB0000000077799461');
  assert.equal(raast.validIban('PK00MEZN0000000000000000'), null, 'placeholder fails the mod-97 check');
  assert.equal(raast.p2pFromIban('PK71TMFB0000000077799461'), wallet, 'same text the wallet app prints');
  assert.deepEqual(raast.staticPayload({ MERCHANT_IBAN: 'PK71TMFB0000000077799461' }), { payload: wallet, demo: false });
  assert.equal(raast.staticPayload({ MERCHANT_IBAN: 'PK00MEZN0000000000000000' }).demo, true);
  assert.equal(raast.staticPayload({ STATIC_RAAST_QR_PAYLOAD: wallet, MERCHANT_IBAN: 'x' }).payload, wallet);
});

test('bank alert parser: amount, TID, sender, channel and credit wording', () => {
  const easypaisa = raast.parseTranscript('Dear Customer, you have received Rs. 2,713.57 from MUHAMMAD ALI (03001234567) in your easypaisa account. Trx ID: 31234567890. Bal: Rs. 5,000.00');
  assert.deepEqual({ ...easypaisa }, { amount: 2713.57, tid: '31234567890', senderInfo: 'MUHAMMAD ALI (03001234567)', channel: 'EASYPAISA', isCredit: true });
  assert.equal(raast.parseTranscript('Rs 2,713.57 has been transferred to your easypaisa account from Ali via Raast. TID 9988776655').isCredit, true);
  const sms = raast.parseTranscript('Rs. 1,500.43 received from Muhammad Ali (0301-XXXXXXX) via Raast. TID: 984726152. New Balance: Rs. 15,200.43.');
  assert.deepEqual({ ...sms }, { amount: 1500.43, tid: '984726152', senderInfo: 'Muhammad Ali (0301-XXXXXXX)', channel: 'RAAST', isCredit: true });
  assert.equal(raast.parseTranscript('PKR 2,000.10 credited to your JazzCash wallet. Trx ID 77AB991').channel, 'JAZZCASH');
  assert.equal(raast.parseTranscript('Rs. 500.00 sent to Ali via Raast. TID 12345').isCredit, false, 'outgoing money is not a credit');
  assert.equal(raast.parseTranscript('You received a cashback offer of Rs. 100.00!').isCredit, false, 'promotions are not credits');
});

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_raast';
let available = true;
const fx = {};
const M = {};
const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Service', 'Booking', 'Payment', 'PaymentLedger', 'PaymentTranscript', 'Notification']) M[name] = require(`../src/models/${name}`);
  await M.PaymentLedger.init();
  const owner = await M.User.create({ name: 'Owner', email: 'owner@raast.test', password: 'x'.repeat(20), role: 'company' });
  const company = await M.Company.create({ owner: owner._id, name: 'Raast Plumbing', slug: 'raast-plumbing', email: 'r@raast.test', city: 'Lahore', approvalStatus: 'approved' });
  owner.company = company._id; await owner.save();
  const service = await M.Service.create({ company: company._id, serviceId: 'SVC-1', name: 'Pipe repair', category: 'Plumbing', price: 1500, status: 'Active' });
  const customer = await M.User.create({ name: 'Sara Khan', email: 'sara@raast.test', password: 'x'.repeat(20), role: 'customer', phone: '03001112223', address: 'House 5, Lahore' });
  const exempt = await M.User.create({ name: 'Humayun Khalid', email: 'exempt@raast.test', password: 'x'.repeat(20), role: 'customer', phone: '03345666684', address: 'House 1, Lahore', paymentExempt: true });
  const admin = await M.User.create({ name: 'Admin', email: 'admin@raast.test', password: 'x'.repeat(20), role: 'super-admin' });
  Object.assign(fx, { owner, company, service, customer, exempt, admin });
});

test.after(async () => {
  if (!available) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

const token = (user) => jwt.sign({ sub: String(user._id), role: user.role, sv: user.sessionVersion }, require('../src/config/security').getJwtSecret(), { expiresIn: '5m' });

async function withServer(run) {
  const app = require('../src/app');
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try { return await run(`http://127.0.0.1:${server.address().port}/api`); } finally { server.close(); }
}

const call = (base, user, method, path, body, headers = {}) => fetch(`${base}${path}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${token(user)}` } : {}), ...headers },
  body: body ? JSON.stringify(body) : undefined,
}).then(async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) }));

const book = (base, user) => call(base, user, 'POST', '/bookings', {
  companyId: String(fx.company._id), serviceId: String(fx.service._id), fulfillment: 'onsite',
  scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), location: 'House 5, Lahore',
});

test('customer booking opens a unique Raast payment; the business cannot start it unpaid', async (t) => {
  if (skip(t)) return;
  await withServer(async (base) => {
    const first = await book(base, fx.customer);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const { payment } = first.body;
    assert.equal(payment.state, 'PENDING_PAYMENT');
    assert.equal(payment.baseAmount, first.body.booking.pricing.finalTotal);
    assert.ok(payment.payableAmount > payment.baseAmount && payment.payableAmount < payment.baseAmount + 1);
    assert.match(payment.qrImageBase64, /^data:image\/png;base64,/);
    assert.ok(payment.qrPayload.includes(`54${String(payment.payableAmount.toFixed(2).length).padStart(2, '0')}${payment.payableAmount.toFixed(2)}`));
    assert.ok(new Date(payment.expiresAt) > new Date(Date.now() + 29 * 60_000));
    // Many open bookings for the same price never share an amount.
    const amounts = new Set([payment.payableAmount]);
    for (let i = 0; i < 6; i += 1) amounts.add((await book(base, fx.customer)).body.payment.payableAmount);
    assert.equal(amounts.size, 7);
    // The business sees the state, not the QR, and cannot move the job on yet.
    const companyView = await call(base, fx.owner, 'GET', `/bookings/${first.body.booking._id}/payment`);
    assert.equal(companyView.body.payment.state, 'PENDING_PAYMENT');
    assert.equal(companyView.body.payment.qrImageBase64, undefined);
    const start = await call(base, fx.owner, 'PATCH', `/bookings/${first.body.booking._id}`, { status: 'Assigned' });
    assert.equal(start.status, 409);
    assert.match(start.body.message, /not paid/);
    fx.firstBooking = first.body.booking._id;
    fx.firstAmount = payment.payableAmount;
  });
});

test('exempt test account: no payment step, the business can start right away', async (t) => {
  if (skip(t)) return;
  await withServer(async (base) => {
    const result = await book(base, fx.exempt);
    assert.equal(result.status, 201);
    assert.equal(result.body.payment.required, false);
    assert.equal(result.body.payment.state, 'EXEMPT');
    const start = await call(base, fx.owner, 'PATCH', `/bookings/${result.body.booking._id}`, { status: 'Assigned' });
    assert.doesNotMatch(String(start.body.message || ''), /not paid/i, 'payment no longer blocks the job');
    // The flag cannot be set through the profile API.
    await call(base, fx.customer, 'PUT', '/auth/profile', { name: 'Sara Khan', paymentExempt: true });
    assert.equal((await M.User.findById(fx.customer._id)).paymentExempt, false);
  });
});

test('webhook: secret required; bank alert with no admin online -> AI approves, ledger row, live events', async (t) => {
  if (skip(t)) return;
  const socket = require('../src/socket');
  const events = [];
  const original = socket.broadcastPayment;
  socket.broadcastPayment = (booking, type, details) => events.push({ type, state: booking.raast?.state, details });
  try {
    await withServer(async (base) => {
      const sms = `Rs. ${fx.firstAmount.toLocaleString('en-PK', { minimumFractionDigits: 2 })} received from Muhammad Ali (0301-XXXXXXX) via Raast. TID: 984726152. New Balance: Rs. 15,200.43.`;
      const noSecret = await call(base, null, 'POST', '/webhooks/payment-transcript', { rawTranscript: sms });
      assert.equal(noSecret.status, 401);
      const result = await call(base, null, 'POST', '/webhooks/payment-transcript', { source: 'ANDROID_SMS_FORWARDER', sender: '8558', rawTranscript: sms }, { 'X-Webhook-Secret': 'test-webhook-secret-123' });
      assert.equal(result.status, 200, JSON.stringify(result.body));
      assert.equal(result.body.matched, true);
      assert.equal(result.body.state, 'SERVICE_DELIVERED');
      assert.equal(result.body.decision.approved, true);
      assert.ok(result.body.decision.confidence >= 0.9);
      const booking = await M.Booking.findById(fx.firstBooking);
      assert.equal(booking.paymentStatus, 'paid');
      assert.equal(booking.raast.verifiedByType, 'AI_AGENT');
      assert.deepEqual(booking.statusHistory.map((h) => h.status), ['Pending'], 'payment does not add a second "Requested" row');
      const entry = await M.PaymentLedger.findOne({ booking: booking._id }).lean();
      assert.equal(entry.tid, '984726152');
      assert.equal(entry.receivedAmount, fx.firstAmount);
      assert.equal(entry.paymentChannel, 'RAAST');
      assert.equal(entry.paymentReceivedTranscript.startsWith(sms), true, 'verbatim transcript');
      assert.equal(entry.verifiedBy, 'AI_AGENT (Auto-Fallback)');
      assert.equal((await M.Payment.findOne({ booking: booking._id })).method, 'raast');
      assert.ok(await M.Notification.exists({ recipientCompany: fx.company._id, type: 'payment' }));
      assert.deepEqual(events.map((e) => e.type), ['payment:alert-matched', 'payment:approved']);
      // Now the business can start the job.
      const start = await call(base, fx.owner, 'PATCH', `/bookings/${fx.firstBooking}`, { status: 'Assigned' });
      assert.doesNotMatch(String(start.body.message || ''), /not paid/i, 'payment no longer blocks the job');
      fx.ledgerId = String(entry._id);
    });
  } finally { socket.broadcastPayment = original; }
});

test('ledger rows are permanent', async (t) => {
  if (skip(t)) return;
  await assert.rejects(M.PaymentLedger.updateOne({ _id: fx.ledgerId }, { $set: { receivedAmount: 1 } }), /permanent/);
  await assert.rejects(M.PaymentLedger.deleteOne({ _id: fx.ledgerId }), /permanent/);
  const entry = await M.PaymentLedger.findById(fx.ledgerId);
  entry.receivedAmount = 1;
  await assert.rejects(entry.save(), /permanent/);
  assert.equal((await M.PaymentLedger.findById(fx.ledgerId)).receivedAmount, fx.firstAmount);
});

test('AI verifier refuses a reused TID, a wrong amount and proof without a bank alert', async (t) => {
  if (skip(t)) return;
  const payments = require('../src/payments/service');
  await withServer(async (base) => {
    const reused = (await book(base, fx.customer)).body;
    const sms = `Rs. ${reused.payment.payableAmount.toFixed(2)} received from X via Raast. TID: 984726152.`;
    const result = await call(base, null, 'POST', '/webhooks/payment-transcript', { rawTranscript: sms }, { 'X-Webhook-Secret': 'test-webhook-secret-123' });
    assert.equal(result.body.state, 'NEEDS_MANUAL_REVIEW');
    assert.match(result.body.decision.reasoning, /already used/);

    // Wrong amount: the alert does not match any open booking, so it waits unmatched for an admin.
    const unmatched = await call(base, null, 'POST', '/webhooks/payment-transcript', { rawTranscript: 'Rs. 1.00 received via Raast. TID: 55555555.' }, { 'X-Webhook-Secret': 'test-webhook-secret-123' });
    assert.equal(unmatched.status, 202);
    assert.equal(unmatched.body.matched, false);

    // Customer proof alone: never auto-approved.
    const proofOnly = (await book(base, fx.customer)).body;
    const proof = await call(base, fx.customer, 'POST', `/bookings/${proofOnly.booking._id}/submit-proof`, { tid: 'ABC12345' });
    assert.equal(proof.status, 200, JSON.stringify(proof.body));
    assert.equal(proof.body.payment.state, 'NEEDS_MANUAL_REVIEW');
    const bad = await call(base, fx.customer, 'POST', `/bookings/${proofOnly.booking._id}/submit-proof`, { tid: '<script>' });
    assert.equal(bad.status, 400);
    const madeUp = await call(base, fx.customer, 'POST', `/bookings/${proofOnly.booking._id}/submit-proof`, { tid: 'hello world' });
    assert.equal(madeUp.status, 400);
    // A TID already in the ledger for another booking cannot be claimed again.
    const reusedProof = await call(base, fx.customer, 'POST', `/bookings/${proofOnly.booking._id}/submit-proof`, { tid: '984726152' });
    assert.equal(reusedProof.status, 409);
    assert.match(reusedProof.body.message, /already used/);
    fx.proofOnly = proofOnly.booking._id;
    assert.equal(payments.paymentBlocks(await M.Booking.findById(fx.proofOnly)) !== null, true);
  });
});

test('business online: the business is asked first; timeout hands it to the AI verifier', async (t) => {
  if (skip(t)) return;
  const presence = require('../src/realtime/presence');
  const payments = require('../src/payments/service');
  const original = presence.onlineCount;
  presence.onlineCount = async (companyId) => (String(companyId) === String(fx.company._id) ? 1 : 0);
  try {
    await withServer(async (base) => {
      const created = (await book(base, fx.customer)).body;
      const sms = `PKR ${created.payment.payableAmount.toFixed(2)} credited to your account via Raast from Bilal. Ref No 7788990011.`;
      const result = await call(base, null, 'POST', '/webhooks/payment-transcript', { rawTranscript: sms }, { 'X-Webhook-Secret': 'test-webhook-secret-123' });
      assert.equal(result.body.state, 'AWAITING_VERIFICATION');
      assert.equal(result.body.decision.waitingFor, 'COMPANY');
      assert.ok(await M.Notification.exists({ recipientCompany: fx.company._id, title: 'Payment to check' }));
      assert.equal(await payments.escalateOverdue(new Date()), 0, 'not overdue yet');
      assert.equal(await payments.escalateOverdue(new Date(Date.now() + 121_000)), 1);
      const booking = await M.Booking.findById(created.booking._id);
      assert.equal(booking.raast.state, 'SERVICE_DELIVERED');
      assert.equal(booking.raast.verifiedByType, 'AI_AGENT');
    });
  } finally { presence.onlineCount = original; }
});

test('the booked business approves and rejects; the Super Admin only sees receipts', async (t) => {
  if (skip(t)) return;
  await withServer(async (base) => {
    // The Super Admin sees what waits (read-only) and cannot approve or reject any more.
    const adminQueue = await call(base, fx.admin, 'GET', '/admin/payment-checks');
    assert.equal(adminQueue.status, 200);
    assert.ok(adminQueue.body.bookings.some((b) => String(b._id) === String(fx.proofOnly)));
    assert.equal(adminQueue.body.unmatched.length, 1);
    const adminTry = await call(base, fx.admin, 'POST', `/admin/payment-checks/${fx.proofOnly}/approve`, { receivedAmount: 1, tid: 'ABC12345' });
    assert.equal(adminTry.status, 404);
    const adminReject = await call(base, fx.admin, 'POST', `/admin/payment-checks/${fx.proofOnly}/reject`, { reason: 'No money arrived for this amount' });
    assert.equal(adminReject.status, 404);

    // Another business never sees or approves this booking's payment.
    const otherOwner = await M.User.create({ name: 'Other', email: 'other@raast.test', password: 'x'.repeat(20), role: 'company' });
    const other = await M.Company.create({ owner: otherOwner._id, name: 'Other Co', slug: 'other-co', email: 'o@raast.test', city: 'Lahore', approvalStatus: 'approved' });
    otherOwner.company = other._id; await otherOwner.save();
    const otherQueue = await call(base, otherOwner, 'GET', '/company/payment-checks');
    assert.equal(otherQueue.status, 200);
    assert.equal(otherQueue.body.bookings.length, 0);
    const otherTry = await call(base, otherOwner, 'POST', `/company/payment-checks/${fx.proofOnly}/approve`, { receivedAmount: 5000, tid: 'ABC12345', checkedInApp: true });
    assert.equal(otherTry.status, 404);
    const customerTryQueue = await call(base, fx.customer, 'GET', '/company/payment-checks');
    assert.equal(customerTryQueue.status, 403);

    const queue = await call(base, fx.owner, 'GET', '/company/payment-checks');
    assert.equal(queue.status, 200);
    const target = queue.body.bookings.find((b) => String(b._id) === String(fx.proofOnly));
    assert.ok(target);
    const live = await call(base, fx.owner, 'GET', `/company/payment-checks/${fx.proofOnly}/tid-check?tid=984726152`);
    assert.equal(live.body.ok, false);
    assert.match(live.body.message, /already used/);
    const due = target.raast.payableAmount;
    // Every approval needs the amount actually seen and a valid TID.
    for (const [body, pattern] of [
      [{ tid: 'ABC12345' }, /amount/i],
      [{ receivedAmount: 'abc', tid: 'ABC12345' }, /amount/i],
      [{ receivedAmount: due }, /TID/],
      [{ receivedAmount: due, tid: 'x' }, /TID/],
      [{ receivedAmount: due, tid: 'abcdefgh', checkedInApp: true }, /TID/],
      [{ receivedAmount: due, tid: '111111', checkedInApp: true }, /real TID/],
      // Used on another payment, or not the TID the customer submitted.
      [{ receivedAmount: due, tid: '984726152', checkedInApp: true }, /already used/],
      [{ receivedAmount: due, tid: 'XYZ98765', checkedInApp: true }, /customer submitted/],
      // No bank alert: the customer's TID is unverified, so the admin must confirm they checked the app.
      [{ receivedAmount: due, tid: 'ABC12345', note: 'Looks fine' }, /not verified/i],
      [{ receivedAmount: 1, tid: 'ABC12345', checkedInApp: true }, /less than/i],
      [{ receivedAmount: due + 5, tid: 'ABC12345', checkedInApp: true }, /note/i],
    ]) {
      const refused = await call(base, fx.owner, 'POST', `/company/payment-checks/${fx.proofOnly}/approve`, body);
      assert.ok([400, 409].includes(refused.status), JSON.stringify(body));
      assert.match(refused.body.message, pattern);
    }
    const approved = await call(base, fx.owner, 'POST', `/company/payment-checks/${fx.proofOnly}/approve`, { receivedAmount: due, tid: 'ABC12345', note: 'Checked in the bank app', checkedInApp: true });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.entry.verifiedBy, 'COMPANY (Raast Plumbing · owner@raast.test)');
    assert.equal(approved.body.entry.verifiedByType, 'COMPANY');
    assert.equal(approved.body.entry.tid, 'ABC12345');
    const twice = await call(base, fx.owner, 'POST', `/company/payment-checks/${fx.proofOnly}/approve`, { receivedAmount: due, tid: 'ABC99999' });
    assert.equal(twice.status, 409);

    const toReject = (await book(base, fx.customer)).body.booking._id;
    const vague = await call(base, fx.owner, 'POST', `/company/payment-checks/${toReject}/reject`, { reason: 'no' });
    assert.equal(vague.status, 400);
    const rejected = await call(base, fx.owner, 'POST', `/company/payment-checks/${toReject}/reject`, { reason: 'No money arrived for this amount' });
    assert.equal(rejected.status, 200);
    const renewed = await call(base, fx.customer, 'POST', `/bookings/${toReject}/payment/renew`);
    assert.equal(renewed.status, 200);
    assert.equal(renewed.body.payment.state, 'PENDING_PAYMENT');

    const all = await call(base, fx.admin, 'GET', '/admin/payment-ledger');
    assert.equal(all.body.total, 3);
    assert.equal(all.body.entries[0].paymentReceivedTranscript, undefined, 'list omits the transcript');
    // The receipt reaches the Super Admin's ledger.
    const byBusiness = await call(base, fx.admin, 'GET', '/admin/payment-ledger?verifiedBy=COMPANY');
    assert.equal(byBusiness.body.total, 1);
    assert.equal(byBusiness.body.entries[0].companyName, 'Raast Plumbing');
    const byTid = await call(base, fx.admin, 'GET', '/admin/payment-ledger?q=984726152');
    assert.equal(byTid.body.total, 1);
    const one = await call(base, fx.admin, 'GET', `/admin/payment-ledger/${byTid.body.entries[0]._id}`);
    assert.match(one.body.entry.paymentReceivedTranscript, /TID: 984726152/);
    const customerTry = await call(base, fx.customer, 'GET', '/admin/payment-ledger');
    assert.ok([401, 403].includes(customerTry.status));
  });
});

test('unpaid windows expire and can be renewed with a new amount', async (t) => {
  if (skip(t)) return;
  const payments = require('../src/payments/service');
  await withServer(async (base) => {
    const created = (await book(base, fx.customer)).body;
    assert.ok(await payments.expireStale(new Date(Date.now() + 31 * 60_000)) >= 1);
    const status = await call(base, fx.customer, 'GET', `/bookings/${created.booking._id}/status`);
    assert.equal(status.body.state, 'EXPIRED');
    const renewed = await call(base, fx.customer, 'POST', `/bookings/${created.booking._id}/payment/renew`);
    assert.equal(renewed.body.payment.state, 'PENDING_PAYMENT');
    assert.ok(renewed.body.payment.qrImageBase64);
  });
});
