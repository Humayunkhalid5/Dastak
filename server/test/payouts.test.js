// Business payouts: share fixed per payment by the commission, balances, recorded
// payouts that cannot exceed what is due, reversals, permanence, payout accounts.
const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

process.env.PAYMENT_WEBHOOK_SECRET = 'test-webhook-secret-123';
process.env.STATIC_RAAST_QR_PAYLOAD = '';

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_payouts';
let available = true;
const fx = {};
const M = {};
const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Service', 'Booking', 'PaymentLedger', 'PayoutLedger', 'PlatformSetting', 'Notification']) M[name] = require(`../src/models/${name}`);
  await M.PaymentLedger.init();
  const owner = await M.User.create({ name: 'Owner', email: 'owner@payout.test', password: 'x'.repeat(20), role: 'company' });
  const company = await M.Company.create({ owner: owner._id, name: 'Payout Plumbing', slug: 'payout-plumbing', email: 'p@payout.test', city: 'Lahore', approvalStatus: 'approved' });
  owner.company = company._id; await owner.save();
  const service = await M.Service.create({ company: company._id, serviceId: 'SVC-P', name: 'Pipe repair', category: 'Plumbing', price: 1000, status: 'Active' });
  const customer = await M.User.create({ name: 'Sara Khan', email: 'sara@payout.test', password: 'x'.repeat(20), role: 'customer', phone: '03001112223', address: 'House 5, Lahore' });
  const admin = await M.User.create({ name: 'Admin', email: 'admin@payout.test', password: 'x'.repeat(20), role: 'super-admin' });
  Object.assign(fx, { owner, company, service, customer, admin });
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
  method, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${token(user)}` } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined,
}).then(async (response) => ({ status: response.status, body: await response.json().catch(() => ({})) }));

/** A customer books and pays (bank alert, no admin online -> AI verifier approves). */
async function paidBooking(base, tid) {
  const created = await call(base, fx.customer, 'POST', '/bookings', { companyId: String(fx.company._id), serviceId: String(fx.service._id), fulfillment: 'onsite', scheduledAt: new Date(Date.now() + 86_400_000).toISOString(), location: 'House 5, Lahore' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const alert = await call(base, null, 'POST', '/webhooks/payment-transcript', { rawTranscript: `Rs. ${created.body.payment.payableAmount.toFixed(2)} received from Sara via Raast. TID: ${tid}.` }, { 'X-Webhook-Secret': 'test-webhook-secret-123' });
  assert.equal(alert.body.state, 'SERVICE_DELIVERED', JSON.stringify(alert.body));
  return created.body.payment;
}

test('commission is fixed on each payment; balances, payouts, reversals', async (t) => {
  if (skip(t)) return;
  await withServer(async (base) => {
    const first = await paidBooking(base, 'TIDPAYOUT001'); // 0% commission
    const setRate = await call(base, fx.admin, 'PUT', '/admin/payouts/settings', { commissionPercent: 10 });
    assert.equal(setRate.body.commissionPercent, 10);
    assert.equal((await call(base, fx.admin, 'PUT', '/admin/payouts/settings', { commissionPercent: 80 })).status, 400);
    const second = await paidBooking(base, 'TIDPAYOUT002'); // 10% commission

    const rows = await M.PaymentLedger.find({ company: fx.company._id }).sort({ createdAt: 1 }).lean();
    assert.equal(rows[0].commissionPercent, 0);
    assert.equal(rows[0].businessShare, first.baseAmount);
    assert.equal(rows[1].commissionPercent, 10);
    assert.equal(rows[1].commissionAmount, Math.round(second.baseAmount * 10) / 100);
    const earned = Math.round((rows[0].businessShare + rows[1].businessShare) * 100) / 100;

    const summary = await call(base, fx.admin, 'GET', '/admin/payouts');
    const row = summary.body.businesses.find((item) => item.companyId === String(fx.company._id));
    assert.equal(row.earned, earned);
    assert.equal(row.due, earned);
    assert.equal(row.sendTo, '', 'no payout account yet');

    // The business adds where it wants to be paid.
    assert.equal((await call(base, fx.owner, 'PUT', '/company/payout-account', { method: 'easypaisa', accountTitle: 'Payout Plumbing', accountNumber: '0300 1234' })).status, 400);
    const account = await call(base, fx.owner, 'PUT', '/company/payout-account', { method: 'easypaisa', accountTitle: 'Payout Plumbing', accountNumber: '0300 1234567' });
    assert.equal(account.status, 200, JSON.stringify(account.body));
    assert.equal(account.body.payoutAccount.accountNumber, '03001234567');
    assert.equal((await call(base, fx.customer, 'PUT', '/company/payout-account', { method: 'easypaisa', accountTitle: 'x', accountNumber: '03001234567' })).status, 403);

    // Paying more than is due is refused; a partial payout is recorded.
    const tooMuch = await call(base, fx.admin, 'POST', '/admin/payouts', { companyId: String(fx.company._id), amount: earned + 1, method: 'easypaisa' });
    assert.equal(tooMuch.status, 409);
    const paid = await call(base, fx.admin, 'POST', '/admin/payouts', { companyId: String(fx.company._id), amount: 1000, method: 'easypaisa', reference: 'EP-778899' });
    assert.equal(paid.status, 201, JSON.stringify(paid.body));
    assert.equal(paid.body.entry.sentTo, 'Easypaisa 03001234567 (Payout Plumbing)');
    assert.equal(paid.body.balance.due, Math.round((earned - 1000) * 100) / 100);
    assert.ok(await M.Notification.exists({ recipientCompany: fx.company._id, title: 'Payout sent' }));

    // The business sees the same numbers.
    const mine = await call(base, fx.owner, 'GET', '/company/payouts');
    assert.equal(mine.status, 200);
    assert.equal(mine.body.balance.paid, 1000);
    assert.equal(mine.body.payouts.length, 1);
    assert.equal(mine.body.earnings.length, 2);
    assert.equal(mine.body.commissionPercent, 10);

    // Payout rows are permanent; a mistake is undone with a reversal.
    await assert.rejects(M.PayoutLedger.updateOne({ entryId: paid.body.entry.entryId }, { $set: { amount: 1 } }), /permanent/);
    await assert.rejects(M.PayoutLedger.deleteOne({ entryId: paid.body.entry.entryId }), /permanent/);
    const reversal = await call(base, fx.admin, 'POST', '/admin/payouts', { companyId: String(fx.company._id), reverses: paid.body.entry.entryId, note: 'Sent to the wrong number' });
    assert.equal(reversal.status, 201, JSON.stringify(reversal.body));
    assert.equal(reversal.body.entry.amount, -1000);
    assert.equal(reversal.body.balance.due, earned);
    assert.equal((await call(base, fx.admin, 'POST', '/admin/payouts', { companyId: String(fx.company._id), reverses: paid.body.entry.entryId })).status, 409);

    // Only the Super Admin can record payouts.
    assert.ok([401, 403].includes((await call(base, fx.owner, 'POST', '/admin/payouts', { companyId: String(fx.company._id), amount: 1, method: 'bank' })).status));
  });
});
