// End-to-end Google and LinkedIn sign-in through the real Express routes, with
// the providers simulated: the provider token, userinfo and picture requests
// are answered locally, so no keys or internet access are needed. Runs
// against a throwaway database; skipped when no local MongoDB is reachable.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_oauth_flow';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let server;
let base;
let available = true;
let User;
let Company;
const realFetch = global.fetch;
const providerProfiles = {};

function fakeProviderFetch(url, options) {
  const target = String(url);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (target === 'https://oauth2.googleapis.com/token' || target === 'https://www.linkedin.com/oauth/v2/accessToken') {
    const code = new URLSearchParams(String(options.body)).get('code');
    return Promise.resolve(code === 'bad' ? json({ error: 'invalid_grant' }, 400) : json({ access_token: `token-${code}` }));
  }
  if (target === 'https://openidconnect.googleapis.com/v1/userinfo' || target === 'https://api.linkedin.com/v2/userinfo') {
    const accessToken = String(options.headers.Authorization).replace('Bearer token-', '');
    return Promise.resolve(json(providerProfiles[accessToken]));
  }
  if (target.startsWith('https://pictures.example/')) {
    return Promise.resolve(new Response(PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }));
  }
  return realFetch(url, options);
}

const env = {
  GOOGLE_CLIENT_ID: 'google-id', GOOGLE_CLIENT_SECRET: 'google-secret',
  LINKEDIN_CLIENT_ID: 'linkedin-id', LINKEDIN_CLIENT_SECRET: 'linkedin-secret',
  CLIENT_ORIGIN: 'http://localhost:5173', OAUTH_CALLBACK_BASE_URL: '',
};
const savedEnv = {};

test.before(async () => {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 });
  } catch {
    available = false;
    return;
  }
  await mongoose.connection.dropDatabase();
  for (const [key, value] of Object.entries(env)) { savedEnv[key] = process.env[key]; process.env[key] = value; }
  User = require('../src/models/User');
  Company = require('../src/models/Company');
  global.fetch = fakeProviderFetch;
  const app = require('../src/app');
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}/api/auth/oauth`;
});

test.after(async () => {
  global.fetch = realFetch;
  for (const [key, value] of Object.entries(savedEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  if (server) server.close();
  if (available) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

// Start sign-in, then come back from the provider with `code`, as the browser would.
async function signIn(provider, code) {
  const start = await realFetch(`${base}/${provider}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get('location'));
  const nonceCookie = start.headers.get('set-cookie').split(';')[0];
  const callback = await realFetch(`${base}/${provider}/callback?code=${code}&state=${encodeURIComponent(authorize.searchParams.get('state'))}`, {
    redirect: 'manual', headers: { cookie: nonceCookie },
  });
  return { authorize, status: callback.status, location: callback.headers.get('location') || '', cookies: callback.headers.get('set-cookie') || '' };
}

test('Google sign-up creates a customer with name, email and saved picture, then asks for phone and address', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  providerProfiles.g1 = { sub: 'google-123', email: 'Ayesha.Karim@Example.com', email_verified: true, given_name: 'Ayesha', family_name: 'Karim', picture: 'https://pictures.example/ayesha.png' };
  const result = await signIn('google', 'g1');
  assert.equal(result.authorize.origin + result.authorize.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(result.authorize.searchParams.get('scope'), 'openid email profile');
  assert.equal(result.status, 302);
  assert.equal(result.location, 'http://localhost:5173/customer/profile?oauth=google&complete=1');
  assert.match(result.cookies, /dastak_session=/);
  const user = await User.findOne({ email: 'ayesha.karim@example.com' }).lean();
  assert.equal(user.role, 'customer');
  assert.equal(user.name, 'Ayesha Karim');
  assert.equal(user.googleId, 'google-123');
  assert.match(user.avatar, /^data:image\/png;base64,/);
});

test('signing in again with Google reuses the account and goes to the marketplace', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  const result = await signIn('google', 'g1');
  assert.equal(result.location, 'http://localhost:5173/customer/companies?oauth=google');
  assert.equal(await User.countDocuments({ email: 'ayesha.karim@example.com' }), 1);
});

test('LinkedIn sign-in links a company owner by verified email and opens the workspace', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  const owner = await User.create({ name: 'Bilal Owner', email: 'bilal@shop.pk', password: 'x'.repeat(60), role: 'company' });
  const company = await Company.create({ name: 'Bilal Electronics', slug: 'bilal-electronics', owner: owner._id, email: 'bilal@shop.pk', city: 'Lahore', approvalStatus: 'approved' });
  await User.updateOne({ _id: owner._id }, { company: company._id });
  providerProfiles.l1 = { sub: 'li-777', email: 'bilal@shop.pk', email_verified: true, name: 'Bilal Ahmed', picture: 'https://pictures.example/bilal.png' };
  const result = await signIn('linkedin', 'l1');
  assert.equal(result.location, 'http://localhost:5173/company/dashboard?oauth=linkedin');
  const linked = await User.findById(owner._id).lean();
  assert.equal(linked.linkedinId, 'li-777');
  assert.equal(linked.role, 'company');
  assert.match(linked.avatar, /^data:image\/png;base64,/);
});

test('an unverified provider email is refused and no account is created', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  providerProfiles.l2 = { sub: 'li-888', email: 'someone@else.pk', email_verified: false, name: 'Someone' };
  const result = await signIn('linkedin', 'l2');
  assert.match(result.location, /\/login\?oauth_error=/);
  assert.equal(await User.countDocuments({ email: 'someone@else.pk' }), 0);
});

test('a failed token exchange returns to the login page with an error', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  const result = await signIn('google', 'bad');
  assert.match(result.location, /\/login\?oauth_error=Unable/);
});

test('a callback without the matching state cookie is rejected', async (t) => {
  if (!available) return t.skip('MongoDB not reachable');
  const start = await realFetch(`${base}/google`, { redirect: 'manual' });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const callback = await realFetch(`${base}/google/callback?code=g1&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
  assert.match(callback.headers.get('location'), /oauth_error=OAuth%20session%20expired/);
});
