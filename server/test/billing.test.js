// Phase 5.4: platform invoices. Super Admin generates monthly plan invoices,
// records manual payments and voids; businesses see and download only their own.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.AI_DIGEST_SCHEDULER = 'false';
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_billing';
let available = true;
let server;
let base;
const M = {};
const PASSWORD = 'Granite-Harbor-58';
let hash;

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'AiUsage', 'PlatformInvoice']) M[name] = require(`../src/models/${name}`);
  hash = await require('../src/utils/passwords').hashPassword(PASSWORD);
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
  const type = response.headers.get('content-type') || '';
  return { status: response.status, headers: response.headers, data: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
};

async function business(slug, tier) {
  const owner = await M.User.create({ name: 'Owner Person', email: `${slug}@billing.test`, password: hash, role: 'company' });
  const company = await M.Company.create({ owner: owner._id, name: `${slug} Traders`, slug, email: `${slug}@billing.test`, city: 'Lahore', approvalStatus: 'approved', plan: { tier } });
  owner.company = company._id;
  await owner.save();
  return { owner, company };
}

test('platform invoices: generate, view, pay, void, PDFs and isolation', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  await M.User.create({ name: 'Super Admin', email: 'admin@billing.test', password: hash, role: 'super-admin' });
  const pro = await business('pro-shop', 'pro');
  const biz = await business('big-shop', 'business');
  await business('free-shop', 'free');
  await M.AiUsage.create([
    { company: pro.company._id, feature: 'chat_reply', provider: 'groq', model: 'm', inputTokens: 1000, outputTokens: 200, status: 'ok' },
    { company: pro.company._id, feature: 'copilot', provider: 'groq', model: 'm', inputTokens: 500, outputTokens: 100, status: 'ok' },
  ]);

  const admin = (await call('/admin/auth/login', { method: 'POST', body: { email: 'admin@billing.test', password: PASSWORD } })).data.token;
  const proToken = (await call('/auth/login', { method: 'POST', body: { email: 'pro-shop@billing.test', password: PASSWORD } })).data.token;
  const bizToken = (await call('/auth/login', { method: 'POST', body: { email: 'big-shop@billing.test', password: PASSWORD } })).data.token;
  assert.ok(admin && proToken && bizToken);

  const period = new Date().toISOString().slice(0, 7);
  assert.equal((await call('/admin/billing/generate', { method: 'POST', token: admin, body: { period: '2026-13' } })).status, 400);
  assert.equal((await call('/admin/billing/generate', { method: 'POST', token: proToken, body: { period } })).status, 403, 'businesses cannot generate');
  const generated = await call('/admin/billing/generate', { method: 'POST', token: admin, body: { period } });
  assert.equal(generated.status, 201);
  assert.deepEqual({ created: generated.data.summary.created, existing: generated.data.summary.existing }, { created: 2, existing: 0 }, 'paid plans only');
  const again = await call('/admin/billing/generate', { method: 'POST', token: admin, body: { period } });
  assert.equal(again.data.summary.created, 0, 'running twice creates no duplicates');

  const list = await call(`/admin/billing/invoices?period=${period}`, { token: admin });
  assert.equal(list.data.invoices.length, 2);
  const proInvoice = list.data.invoices.find((row) => row.companyName === 'pro-shop Traders');
  assert.equal(proInvoice.totalPKR, 2999);
  assert.equal(proInvoice.usage.aiReplies, 1);
  assert.equal(proInvoice.usage.modelCalls, 2);
  assert.equal(proInvoice.usage.tokens, 1800);
  assert.match(proInvoice.number, /^DST-INV-\d{4}-\d{2}-\d{4}$/);

  // Businesses see only their own invoices.
  const mine = await call('/company/billing/invoices', { token: proToken });
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.data.invoices.map((row) => row.number), [proInvoice.number]);
  assert.equal((await call(`/company/billing/invoices/${proInvoice.id}/pdf`, { token: bizToken })).status, 404, 'another business cannot download it');
  const pdf = await call(`/company/billing/invoices/${proInvoice.id}/pdf`, { token: proToken });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');

  // Manual payment, then no second payment or void.
  assert.equal((await call(`/admin/billing/invoices/${proInvoice.id}/payment`, { method: 'POST', token: admin, body: { method: 'card', reference: 'x' } })).status, 400, 'no card payments');
  assert.equal((await call(`/admin/billing/invoices/${proInvoice.id}/payment`, { method: 'POST', token: admin, body: { method: 'jazzcash', reference: '<script>' } })).status, 400);
  const paid = await call(`/admin/billing/invoices/${proInvoice.id}/payment`, { method: 'POST', token: admin, body: { method: 'jazzcash', reference: 'TXN 12345' } });
  assert.equal(paid.status, 200);
  assert.equal(paid.data.invoice.status, 'paid');
  assert.equal((await call(`/admin/billing/invoices/${proInvoice.id}/payment`, { method: 'POST', token: admin, body: { method: 'bank' } })).status, 409);
  assert.equal((await call(`/admin/billing/invoices/${proInvoice.id}/void`, { method: 'POST', token: admin, body: { reason: 'mistake' } })).status, 409);

  const bizInvoice = list.data.invoices.find((row) => row.companyName === 'big-shop Traders');
  assert.equal((await call(`/admin/billing/invoices/${bizInvoice.id}/void`, { method: 'POST', token: admin, body: {} })).status, 400, 'void needs a reason');
  const voided = await call(`/admin/billing/invoices/${bizInvoice.id}/void`, { method: 'POST', token: admin, body: { reason: 'Plan changed mid-month' } });
  assert.equal(voided.data.invoice.status, 'void');
  const totals = (await call('/admin/billing/invoices', { token: admin })).data.totals;
  assert.deepEqual(totals, { paidPKR: 2999, duePKR: 0 });
  assert.equal((await call('/admin/billing/invoices/not-an-id/pdf', { token: admin })).status, 404);
});
