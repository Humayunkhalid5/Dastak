// Security regression tests: credential rules, injection filtering, uploads,
// and access to other people's data. Runs the real app against a throwaway
// MongoDB database; the database parts skip when MongoDB is not running.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

process.env.AI_DIGEST_SCHEDULER = 'false';
process.env.ML_TRAIN_SCHEDULER = 'false';

const { passwordProblem, normalizeEmail, personNameProblem, businessNameProblem, phoneProblem } = require('../src/utils/credentials');
const { findProblem } = require('../src/middleware/sanitize');
const { validateLogo, validateBusinessLicense } = require('../src/utils/uploads');

// ------------------------------------------------------------------ credential rules
test('weak and guessable passwords are refused', () => {
  const weak = ['1', '@123', 'admin@123', '12345678', 'password', 'Password123!', 'P@ssw0rd2024', 'pakistan123!', 'Lahore@2024', 'Bismillah786!',
    'Qwerty12345', '1234567890a', 'aaaa1111bbbb', 'Welcome2Dastak!', 'abcdefghij1', ' Leading-space9', 'onlyletterslong'];
  for (const password of weak) assert.ok(passwordProblem(password), `"${password}" should be refused`);
  assert.match(passwordProblem('sara.khan2024!', { email: 'sara.khan@example.com' }), /email/);
  assert.match(passwordProblem('Hamza-Tiger-77', { name: 'Hamza Ali' }), /name/);
});

test('strong passwords are accepted', () => {
  for (const password of ['Monsoon-Kite-42', 'blue tiger river 7', 'Xk9#mPq2vLz', 'Chai&Samosa2025', 'correct horse battery 9']) {
    assert.equal(passwordProblem(password, { email: 'sara@example.com', name: 'Sara Khan' }), null, password);
  }
});

test('emails must be real-looking addresses', () => {
  for (const email of ['user@123', 'a@b', '@123', 'x@y.c', 'a..b@x.com', 'a@x..com', '<s>@x.com', 'a b@x.com', 'no-at-sign.com', { $ne: null }]) {
    assert.equal(normalizeEmail(email), null, JSON.stringify(email));
  }
  assert.equal(normalizeEmail('  Sara.Khan@Gmail.COM '), 'sara.khan@gmail.com');
  assert.equal(normalizeEmail('ali+shop@dastak.pk'), 'ali+shop@dastak.pk');
});

test('names: letters (any script) only for people; no markup or @ anywhere', () => {
  for (const name of ['@123', 'A', '12345', '<script>', 'Ali123', 'admin@x.com', '']) assert.ok(personNameProblem(name), name);
  for (const name of ['Sara Khan', 'سارہ خان', 'Muhammad Ali']) assert.equal(personNameProblem(name), null, name);
  // Only letters and single spaces (the business's rule).
  for (const name of ["O'Neil", 'Ali-Khan', 'Ali Jr.', 'Ali_Khan']) assert.ok(personNameProblem(name), name);
  for (const name of ['<b>x</b>', '123', '@shop', '{{evil}}']) assert.ok(businessNameProblem(name), name);
  for (const name of ['A&B Traders', '7-Eleven Lahore', 'Karachi Biryani House']) assert.equal(businessNameProblem(name), null, name);
  // Exactly 11 digits and nothing else.
  assert.equal(phoneProblem('03001234567'), null);
  for (const phone of ['0300 1234567', '+92 300 1234567', '0300-1234567', '0300123456', '030012345678', 'call me']) assert.ok(phoneProblem(phone), phone);
});

test('every form shares the phone, email, text and number checks', () => {
  const { normalizePhoneInput, changedPhoneProblem, emailProblem, textProblem, numberProblem } = require('../src/utils/credentials');
  assert.equal(normalizePhoneInput('+92 300-1234567'), '03001234567');
  assert.equal(normalizePhoneInput('0300 1234 5678 9'), '03001234567');
  // A number saved before the 11-digit rule may stay; a changed one must pass.
  assert.equal(changedPhoneProblem('+92 300 1234567', '+92 300 1234567'), null);
  assert.ok(changedPhoneProblem('+92 300 7654321', '+92 300 1234567'));
  assert.ok(changedPhoneProblem('0300', undefined));
  assert.equal(changedPhoneProblem('', undefined), null);
  assert.ok(changedPhoneProblem('', undefined, { required: true }));
  assert.equal(emailProblem(''), null);
  assert.ok(emailProblem('not-an-email'));
  assert.ok(emailProblem('', { required: true }));
  assert.ok(textProblem('x'.repeat(301), { max: 300 }));
  assert.ok(textProblem('', { required: true }));
  assert.equal(numberProblem('5', { integer: true }), null);
  for (const value of ['abc', '-1', '2.5', '61']) assert.ok(numberProblem(value, { min: 0, max: 60, integer: true }), value);
  const { itemNameProblem, plainTextProblem } = require('../src/utils/credentials');
  for (const name of ['123', '@@@', '<b>x</b>', 'visit www.x.com', 'x', '']) assert.ok(itemNameProblem(name), name);
  for (const name of ['Website design', 'PS5 (Slim)', 'AC 1.5 ton – service', 'Repair & Support']) assert.equal(itemNameProblem(name), null, name);
  assert.ok(plainTextProblem('<script>alert(1)</script>'));
});

test('specialists and customers are refused with a bad phone, name or email before anything is saved', async () => {
  const call = async (handler, body) => {
    let status = 200; let payload;
    const res = { status(code) { status = code; return this; }, json(value) { payload = value; return this; }, end() { return this; } };
    await handler({ body, params: {}, company: { _id: '000000000000000000000001' } }, res);
    return { status, message: payload?.message };
  };
  const technicians = require('../src/controllers/technicianController');
  const customers = require('../src/controllers/customerController');
  for (const [handler, body] of [
    [technicians.createTechnician, { name: 'Ali Khan', phone: '0300' }],
    [technicians.createTechnician, { name: 'Ali Khan', phone: '+92 300 1234567' }],
    [technicians.createTechnician, { name: '123', phone: '03001234567' }],
    [technicians.createTechnician, { name: 'Ali Khan', email: 'nope' }],
    [technicians.createTechnician, { name: 'Ali Khan', experienceYears: -2 }],
    [customers.createCustomer, { name: 'Sara Ahmed', phone: '03001' }],
    [customers.createCustomer, { name: 'Sara Ahmed', email: 'x@' }],
    [require('../src/controllers/serviceController').createService, { name: '123', category: 'Digital Service', price: 100 }],
    [require('../src/controllers/serviceController').createService, { name: 'Website design', category: 'Digital Service', price: -5 }],
    [require('../src/controllers/serviceController').createService, { name: 'Website design', category: '@@', price: 100 }],
  ]) {
    const result = await call(handler, body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.ok(result.message, JSON.stringify(body));
  }
});

test('the browser copies of the rules match the server', () => {
  const body = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
    .replace(/^[\s\S]*?\nconst PASSWORD_MIN/, 'const PASSWORD_MIN')
    .replace(/\n(module\.exports = |export )\{[^}]*\};?\s*$/, '');
  const server = body(path.join(__dirname, '../src/utils/credentials.js'));
  assert.equal(body(path.join(__dirname, '../../client/src/utils/credentials.js')), server, 'client/src/utils/credentials.js is out of date');
  assert.equal(body(path.join(__dirname, '../../admin/src/credentials.js')), server, 'admin/src/credentials.js is out of date');
});

// ------------------------------------------------------------------ request filtering
test('operator injection and prototype pollution are detected', () => {
  assert.ok(findProblem({ email: { $ne: null } }));
  assert.ok(findProblem({ filter: { nested: [{ $where: 'sleep(1000)' }] } }));
  assert.ok(findProblem(JSON.parse('{"__proto__": {"isAdmin": true}}')));
  assert.ok(findProblem({ constructor: { prototype: { x: 1 } } }));
  let deep = {}; const root = deep; for (let i = 0; i < 20; i += 1) { deep.a = {}; deep = deep.a; }
  assert.ok(findProblem(root), 'very deep payloads are refused');
  assert.equal(findProblem({ email: 'a@b.com', items: [{ name: 'x', price: 2 }], note: 'costs $5' }), null, 'normal data passes, including "$" inside values');
});

// ------------------------------------------------------------------ uploads
test('uploads must really be the file type they claim; SVG is refused', () => {
  const png = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString('base64')}`;
  assert.equal(validateLogo(png).mimeType, 'image/png');
  assert.throws(() => validateLogo(`data:image/png;base64,${Buffer.from('<script>alert(1)</script>').toString('base64')}`), /not a real PNG/);
  assert.throws(() => validateLogo(`data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"/>').toString('base64')}`), /approved file type/);
  assert.throws(() => validateBusinessLicense(`data:application/pdf;base64,${Buffer.from('<html>').toString('base64')}`), /not a real PDF/);
  assert.equal(validateBusinessLicense(`data:application/pdf;base64,${Buffer.from('%PDF-1.4\n').toString('base64')}`).mimeType, 'application/pdf');
});

// ------------------------------------------------------------------ the running app
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_security';
let available = true;
let server;
let base;
let M = {};

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['User', 'Company', 'Booking', 'Notification']) M[name] = require(`../src/models/${name}`);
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
  return { status: response.status, data: await response.json().catch(() => null), headers: response.headers };
};

test('sign-up enforces the rules; sign-in cannot be bypassed with operators', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const good = { name: 'Sara Khan', email: 'sara@security.test', password: 'Monsoon-Kite-42', phone: '03001234567', address: 'House 1, DHA Lahore', role: 'customer' };
  for (const [field, value] of [['password', '@123'], ['password', 'Ab!1234'], ['password', 'abcdefg!'], ['password', 'ABCDEFG!'], ['password', 'Abcdefgh'], ['password', 'Abcd1234'], ['name', '@123'], ['name', '<img src=x onerror=alert(1)>'], ['email', 'user@123'], ['phone', 'not a phone']]) {
    const response = await call('/auth/register', { method: 'POST', body: { ...good, [field]: value } });
    assert.equal(response.status, 400, `${field}=${value} → ${response.status}`);
  }
  assert.equal((await call('/auth/register', { method: 'POST', body: { ...good, role: 'super-admin' } })).status, 400, 'cannot sign up as Super Admin');
  const created = await call('/auth/register', { method: 'POST', body: good });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(created.data.user.password, undefined, 'password hash is never returned');

  const injected = await call('/auth/login', { method: 'POST', body: { email: { $ne: null }, password: { $ne: null } } });
  assert.equal(injected.status, 400);
  assert.equal(injected.data.token, undefined);
  const wrong = await call('/auth/login', { method: 'POST', body: { email: good.email, password: 'Wrong-Password-1' } });
  assert.equal(wrong.status, 401);
  assert.equal((await call('/bookings?status[$ne]=x', { token: created.data.token })).status, 400, 'operators in query strings are refused');

  // Customers cannot give themselves a plan, a role or a fake picture.
  const profile = await call('/auth/profile', { method: 'PUT', token: created.data.token, body: { plan: 'Business', role: 'super-admin', name: 'Sara Ahmed' } });
  assert.equal(profile.status, 200);
  const stored = await M.User.findOne({ email: good.email }).lean();
  assert.equal(stored.role, 'customer');
  assert.equal(stored.plan, 'Free Member');
  assert.equal(stored.name, 'Sara Ahmed');
  assert.equal((await call('/auth/profile', { method: 'PUT', token: created.data.token, body: { name: '<script>x</script>' } })).status, 400);
  assert.equal((await call('/auth/change-password', { method: 'POST', token: created.data.token, body: { currentPassword: good.password, newPassword: '12345' } })).status, 400);
  // Sign-ups need 8+ characters with upper and lower case and a special character (the business's choice); nothing else.
  const simple = await call('/auth/register', { method: 'POST', body: { ...good, email: 'simple@security.test', password: 'Abcdef!g' } });
  assert.equal(simple.status, 201, JSON.stringify(simple.data));
});

test('protected routes need a valid session; malformed ids are a 400, not a crash', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  assert.equal((await call('/auth/me')).status, 401);
  assert.equal((await call('/auth/me', { token: 'not-a-jwt' })).status, 401);
  const jwt = require('jsonwebtoken');
  const forged = jwt.sign({ id: new mongoose.Types.ObjectId().toString(), role: 'super-admin' }, 'wrong-secret');
  assert.equal((await call('/admin/users', { token: forged })).status, 401, 'token signed with another secret is refused');
  const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify({ id: 'x', role: 'super-admin' })).toString('base64url')}.`;
  assert.equal((await call('/admin/users', { token: none })).status, 401, 'unsigned (alg none) token is refused');
  const login = await call('/auth/login', { method: 'POST', body: { email: 'sara@security.test', password: 'Monsoon-Kite-42' } });
  const bad = await call('/chats/not-an-id/messages', { token: login.data.token });
  assert.ok([400, 404].includes(bad.status), `malformed id → ${bad.status}`);
  assert.equal((await call('/admin/users', { token: login.data.token })).status, 403, 'customers cannot use the admin API');
});

test('a customer cannot read another customer\'s booking or chat', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const owner = await M.User.create({ name: 'Owner One', email: 'owner@security.test', password: 'x'.repeat(20), role: 'company' });
  const company = await M.Company.create({ owner: owner._id, name: 'Secure Plumbing', slug: 'secure-plumbing', email: 'sp@security.test', city: 'Lahore', approvalStatus: 'approved' });
  const victim = await M.User.create({ name: 'Bilal Khan', email: 'bilal@security.test', password: 'x'.repeat(20), role: 'customer' });
  const booking = await M.Booking.create({ reference: 'DST-SEC-0001', company: company._id, customer: victim._id, customerName: 'Bilal Khan', serviceSnapshot: { name: 'Pipe repair', price: 2500 }, scheduledAt: new Date(), location: 'House 9, Street 3, Gulberg' });
  const attacker = await call('/auth/login', { method: 'POST', body: { email: 'sara@security.test', password: 'Monsoon-Kite-42' } });
  for (const route of [`/bookings/${booking._id}`, `/chats/${booking._id}/messages`, `/chats/${booking._id}/ai-state`]) {
    const response = await call(route, { token: attacker.data.token });
    assert.ok([403, 404].includes(response.status), `${route} → ${response.status}`);
    assert.ok(!JSON.stringify(response.data || {}).includes('Street 3'), `${route} leaked the address`);
  }
  const post = await call(`/chats/${booking._id}/messages`, { method: 'POST', token: attacker.data.token, body: { text: 'hi' } });
  assert.ok([403, 404].includes(post.status), `posting into someone else's chat → ${post.status}`);
});

test('security headers are set on API responses', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const response = await call('/health');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(response.headers.get('x-powered-by'), null);
});

test('another website cannot call the API with the visitor\'s cookie (CSRF); request ids are sanitised', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  for (const origin of ['https://evil.example', 'null']) {
    const response = await fetch(`${base}/auth/logout`, { method: 'POST', headers: { Origin: origin, Cookie: 'dastak_session=x' } });
    assert.equal(response.status, 403, `origin ${origin} refused`);
  }
  const injected = await fetch(`${base}/health`, { headers: { 'X-Request-Id': 'abc\u0000<script>x</script>' } }).catch(() => null);
  if (injected) assert.match(injected.headers.get('x-request-id'), /^[A-Za-z0-9._-]+$/);
  const plain = await fetch(`${base}/health`, { headers: { 'X-Request-Id': 'trace-12345678' } });
  assert.equal(plain.headers.get('x-request-id'), 'trace-12345678');
});

test('sockets only accept plain booking ids', async () => {
  const source = require('fs').readFileSync(require('path').join(__dirname, '../src/socket.js'), 'utf8');
  assert.match(source, /typeof bookingId !== 'string' \|\| !mongoose\.isValidObjectId\(bookingId\)/);
});

test('a customer cannot change the bill: no materials, prices or odd quantities from the request', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const company = await M.Company.findOne({ slug: 'secure-plumbing' });
  assert.ok(company, 'runs after the IDOR test fixture');
  const Service = require('../src/models/Service');
  const service = await Service.create({ company: company._id, serviceId: 'SRV-SEC-1', name: 'Pipe repair', category: 'Plumbing', price: 2500, status: 'Active' });
  const login = await call('/auth/login', { method: 'POST', body: { email: 'sara@security.test', password: 'Monsoon-Kite-42' } });
  const response = await call('/bookings', { method: 'POST', token: login.data.token, body: {
    companyId: String(company._id), serviceId: String(service._id), quantity: 'lots', fulfillment: 'onsite',
    scheduledAt: new Date(Date.now() + 86400000).toISOString(), location: 'House 1, DHA Lahore',
    materials: [{ name: 'Gold', quantity: -5, unitPrice: -100000 }], pricing: { finalTotal: 1 }, coordinates: { lat: 999, lng: 999 },
  } });
  assert.ok([200, 201].includes(response.status), JSON.stringify(response.data));
  const booking = response.data.booking;
  assert.equal(booking.materials.length, 0);
  assert.equal(booking.quantity, 1);
  assert.equal(booking.pricing.serviceTotal, 2500);
  assert.equal(booking.pricing.tax, 0, 'no tax is added');
  assert.equal(booking.pricing.finalTotal, 2500);
  assert.equal(booking.tracking?.destination?.lat, undefined, 'impossible coordinates are ignored');
});

test('several services, a special offer from chat, urgent, and a cancellation reason', async (t) => {
  if (!available) { t.skip('MongoDB is not running'); return; }
  const company = await M.Company.findOne({ slug: 'secure-plumbing' });
  const Service = require('../src/models/Service');
  const metre = await Service.create({ company: company._id, serviceId: 'SRV-SEC-2', name: 'Road marking', category: 'Roads', price: 1200, unit: 'per metre', status: 'Active' });
  const fixed = await Service.findOne({ company: company._id, name: 'Pipe repair' });
  const customer = await call('/auth/login', { method: 'POST', body: { email: 'sara@security.test', password: 'Monsoon-Kite-42' } });
  const token = customer.data.token;
  const owner = await M.User.findByIdAndUpdate(company.owner, { company: company._id }, { new: true });
  const { getJwtSecret } = require('../src/config/security');
  const companyToken = owner ? require('jsonwebtoken').sign({ sub: String(owner._id), role: owner.role, sv: owner.sessionVersion }, getJwtSecret(), { expiresIn: '5m' }) : null;
  const base = { companyId: String(company._id), fulfillment: 'onsite', location: 'House 1, DHA Lahore' };

  // Two services in one booking; a per-metre service takes a quantity, a fixed one stays at 1.
  const multi = await call('/bookings', { method: 'POST', token, body: { ...base, scheduledAt: new Date(Date.now() + 86400000).toISOString(), items: [{ serviceId: String(metre._id), quantity: 3 }, { serviceId: String(fixed._id), quantity: 9 }] } });
  assert.equal(multi.status, 201, JSON.stringify(multi.data));
  assert.equal(multi.data.booking.items.length, 2);
  assert.equal(multi.data.booking.pricing.serviceTotal, 3 * 1200 + 2500);
  assert.match(multi.data.booking.serviceSnapshot.name, /\+ 1 more/);

  // Urgent: booked for now.
  const urgent = await call('/bookings', { method: 'POST', token, body: { ...base, urgent: true, items: [{ serviceId: String(fixed._id) }] } });
  assert.equal(urgent.status, 201, JSON.stringify(urgent.data));
  assert.equal(urgent.data.booking.urgent, true);
  assert.ok(Math.abs(new Date(urgent.data.booking.scheduledAt).getTime() - Date.now()) < 60_000);

  // A special offer: only the customer it was made for can book it, once, at its exact price.
  const conversation = multi.data.booking._id;
  if (companyToken) {
    const bad = await call('/company/offers', { method: 'POST', token: companyToken, body: { conversationId: conversation, title: 'x', price: '-5' } });
    assert.equal(bad.status, 400, JSON.stringify(bad.data));
    const made = await call('/company/offers', { method: 'POST', token: companyToken, body: { conversationId: conversation, title: 'Road marking, 1 metre only', details: 'White paint', quantity: 1, unit: 'metre', price: '950.50' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    const mine = await call(`/offers?companyId=${company._id}`, { token });
    assert.ok(mine.data.offers.some((offer) => offer._id === made.data.offer._id));
    const booked = await call('/bookings', { method: 'POST', token, body: { ...base, urgent: true, items: [{ offerId: made.data.offer._id }] } });
    assert.equal(booked.status, 201, JSON.stringify(booked.data));
    assert.equal(booked.data.booking.pricing.finalTotal, 950.5);
    if (booked.data.payment) assert.ok(booked.data.payment.baseAmount === 950.5);
    const again = await call('/bookings', { method: 'POST', token, body: { ...base, urgent: true, items: [{ offerId: made.data.offer._id }] } });
    assert.equal(again.status, 409, 'an offer is booked only once');
  }

  // Cancelling needs a real reason; it is stored with who cancelled.
  const noReason = await call(`/bookings/${multi.data.booking._id}`, { method: 'PATCH', token, body: { status: 'Cancelled' } });
  assert.equal(noReason.status, 400);
  const cancelled = await call(`/bookings/${multi.data.booking._id}`, { method: 'PATCH', token, body: { status: 'Cancelled', reason: 'Found a closer business' } });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
  const stored = await M.Booking.findById(multi.data.booking._id).lean();
  assert.equal(stored.cancellationReason, 'Found a closer business');
  assert.equal(stored.cancelledBy, 'customer');
  assert.ok(await M.Notification.exists({ recipientCompany: company._id, message: /Found a closer business/ }), 'the business is told the reason');
});
