// Phase 5: plans, platform AI switch, company suspension, contact masking and
// the WhatsApp Cloud API channel (signature, inbound mapping, dedupe, outbound).
// DB tests skip when MongoDB is not running.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mongoose = require('mongoose');

process.env.AI_ENABLED = 'true';
process.env.AI_PROVIDER = 'fake';
process.env.EMBEDDING_PROVIDER = 'hash';
process.env.AI_DIGEST_SCHEDULER = 'false';
process.env.WHATSAPP_APP_SECRET = 'test-app-secret';
process.env.WHATSAPP_VERIFY_TOKEN = 'test-verify-token';
process.env.WHATSAPP_ACCESS_TOKEN = 'test-access-token';

const { planFor, plans } = require('../src/config/plans');
const platformSwitch = require('../src/ai/platformSwitch');
const { maskContact } = require('../src/ai/guardrails');
const whatsapp = require('../src/channels/whatsapp');

test('plans: free default, tiers, custom limit and overrides', () => {
  assert.equal(planFor({}).tier, 'free');
  assert.equal(planFor({}, { AI_DEFAULT_MONTHLY_MESSAGE_QUOTA: '250' }).aiReplies, 250);
  assert.equal(planFor({ plan: { tier: 'pro' } }).aiReplies, 3000);
  assert.equal(planFor({ plan: { tier: 'pro', aiReplyLimit: 42 } }).aiReplies, 42);
  assert.equal(planFor({ plan: { tier: 'nope' } }).tier, 'free');
  assert.equal(plans({ PLAN_OVERRIDES: '{"pro":{"pricePKR":2500}}' }).pro.pricePKR, 2500);
  assert.equal(plans({ PLAN_OVERRIDES: 'not json' }).pro.pricePKR, 2999);
});

test('platform pause and company suspension turn AI off', () => {
  const { llmUsable } = require('../src/ai/chatAgent/orchestrator');
  platformSwitch._set({ paused: false });
  assert.equal(llmUsable({}), true);
  assert.equal(llmUsable({ plan: { aiSuspended: true } }), false);
  platformSwitch._set({ paused: true });
  assert.equal(llmUsable({}), false);
  platformSwitch._set({ paused: false });
});

test('maskContact hides names, phones, emails and cards', () => {
  const out = maskContact('Sara Khan here, call 0300-1234567 or +92 321 7654321, mail sara@x.pk, card 4111 1111 1111 1111', ['Sara Khan']);
  assert.ok(!/Sara|Khan|0300|7654321|sara@|4111/.test(out), out);
});

const sign = (body) => `sha256=${crypto.createHmac('sha256', 'test-app-secret').update(body).digest('hex')}`;
const payload = (text, id, from = '923001234567', phoneNumberId = '1234567890') => ({
  object: 'whatsapp_business_account',
  entry: [{ id: 'WABA', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { display_phone_number: '923000000000', phone_number_id: phoneNumberId },
    contacts: [{ profile: { name: 'Bilal' }, wa_id: from }],
    messages: [{ from, id, timestamp: '1765000000', type: 'text', text: { body: text } }],
  } }] }],
});

test('whatsapp: signature check and payload parsing', () => {
  const body = Buffer.from(JSON.stringify(payload('Salam', 'wamid.1')));
  assert.equal(whatsapp.validSignature(body, sign(body)), true);
  assert.equal(whatsapp.validSignature(body, 'sha256=00'), false);
  assert.equal(whatsapp.validSignature(body, undefined), false);
  assert.equal(whatsapp.validSignature(Buffer.from('tampered'), sign(body)), false);
  const items = whatsapp.parseInbound(payload('Salam', 'wamid.1'));
  assert.equal(items.length, 1);
  assert.deepEqual([items[0].phoneNumberId, items[0].waId, items[0].name, items[0].text], ['1234567890', '923001234567', 'Bilal', 'Salam']);
  const image = payload('', 'wamid.2');
  image.entry[0].changes[0].value.messages[0] = { from: '923001234567', id: 'wamid.2', type: 'image' };
  assert.match(whatsapp.parseInbound(image)[0].text, /image/);
});

test('whatsapp: webhook verify and signed POST over HTTP', async () => {
  const app = require('../src/app');
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}/api/webhooks/whatsapp`;
  try {
    const ok = await fetch(`${base}?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=abc123`);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), 'abc123');
    assert.equal((await fetch(`${base}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x`)).status, 403);
    const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
    assert.equal((await fetch(base, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': 'sha256=bad' } })).status, 401);
    assert.equal((await fetch(base, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sign(Buffer.from(body)) } })).status, 200);
  } finally { server.close(); }
});

// ------------------------------------------------------------------ DB
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_phase5';
let available = true;
let M = {};
const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };
const sent = [];

test.before(async () => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; return; }
  await mongoose.connection.dropDatabase();
  for (const name of ['Company', 'User', 'Booking', 'ChatMessage', 'AiConversationState']) M[name] = require(`../src/models/${name}`);
  await Promise.all([M.ChatMessage.syncIndexes(), M.Company.syncIndexes()]);
  whatsapp._setTransport(async (request) => { sent.push(request); return { messages: [{ id: `wamid.out.${sent.length}` }] }; });
});

test.after(async () => {
  if (!available) return;
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

async function waCompany() {
  const owner = await M.User.create({ name: 'WA Owner', email: 'wa-owner@example.test', password: 'x'.repeat(20), role: 'company' });
  return M.Company.create({
    owner: owner._id, name: 'WA Plumbing', slug: 'wa-plumbing', email: 'wa@example.test', city: 'Karachi', approvalStatus: 'approved',
    whatsapp: { phoneNumberId: '1234567890', displayPhone: '+92 300 0000000', enabled: true },
    aiSettings: { enabled: false, mode: 'off' },
  });
}

test('whatsapp inbound creates the customer, chat and message once', async (t) => {
  if (skip(t)) return;
  const company = await waCompany();
  const first = await whatsapp.handleInbound(whatsapp.parseInbound(payload('Pipe leak ho rahi hai, aaj aa sakte hain?', 'wamid.in.1'))[0]);
  assert.ok(first, 'message stored');
  assert.equal(first.channel, 'whatsapp');
  const booking = await M.Booking.findById(first.booking).lean();
  assert.equal(booking.channel, 'whatsapp');
  assert.equal(booking.whatsappWaId, '923001234567');
  assert.equal(String(booking.company), String(company._id));
  const customer = await M.User.findById(first.customer).lean();
  assert.equal(customer.phone, '+923001234567');
  assert.equal(customer.name, 'Bilal');

  // Meta retries the same webhook: no duplicate.
  assert.equal(await whatsapp.handleInbound(whatsapp.parseInbound(payload('Pipe leak ho rahi hai, aaj aa sakte hain?', 'wamid.in.1'))[0]), null);
  // A second message joins the same chat.
  const second = await whatsapp.handleInbound(whatsapp.parseInbound(payload('Address DHA phase 6', 'wamid.in.2'))[0]);
  assert.equal(String(second.booking), String(first.booking));
  assert.equal(await M.ChatMessage.countDocuments({ booking: first.booking, senderRole: 'customer' }), 2);
  // Unknown business number is ignored.
  assert.equal(await whatsapp.handleInbound(whatsapp.parseInbound(payload('hi', 'wamid.in.3', '923009999999', '999'))[0]), null);
});

test('whatsapp outbound: staff reply is sent to the customer phone', async (t) => {
  if (skip(t)) return;
  const company = await M.Company.findOne({ slug: 'wa-plumbing' });
  const booking = await M.Booking.findOne({ company: company._id, channel: 'whatsapp' });
  const before = sent.length;
  const reply = await M.ChatMessage.create({ booking: booking._id, company: company._id, customer: booking.customer, sender: company.owner, senderRole: 'company', text: 'Ji, 4 baje technician aa jayega.' });
  await whatsapp.deliver(reply);
  const call = sent.slice(before).find((item) => item.body.text.body.includes('4 baje'));
  assert.ok(call, 'sent through the Graph API');
  assert.equal(call.body.to, '923001234567');
  assert.match(call.url, /\/1234567890\/messages$/);
  assert.equal(call.token, 'test-access-token');
  const stored = await M.ChatMessage.findById(reply._id).lean();
  assert.equal(stored.delivery.status, 'sent');

  // Web chats are never sent to WhatsApp.
  const webBooking = await M.Booking.create({ reference: 'DST-WEB-1', company: company._id, customer: booking.customer, customerName: 'Bilal', serviceSnapshot: { name: 'Inquiry', price: 0 }, scheduledAt: new Date(), location: 'Karachi' });
  const webReply = await M.ChatMessage.create({ booking: webBooking._id, company: company._id, customer: booking.customer, sender: company.owner, senderRole: 'company', text: 'web only' });
  assert.equal(await whatsapp.deliver(webReply), null);
});

function fakeRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.setHeader = (key, value) => { res.headers[key] = value; };
  return res;
}

test('privacy: owner exports and erases AI data; others cannot erase', async (t) => {
  if (skip(t)) return;
  const privacy = require('../src/controllers/aiPrivacyController');
  const AiKnowledgeItem = require('../src/models/AiKnowledgeItem');
  const AiUsage = require('../src/models/AiUsage');
  const company = await M.Company.findOne({ slug: 'wa-plumbing' });
  const owner = await M.User.findById(company.owner);
  await AiKnowledgeItem.create({ company: company._id, type: 'faq', question: 'Do you work Sundays?', answer: 'Yes, 10 to 4.' });
  await AiUsage.create({ company: company._id, feature: 'chat', provider: 'fake', model: 'fake', inputTokens: 10, outputTokens: 5, status: 'ok' });

  const exported = fakeRes();
  await privacy.exportData({ company }, exported);
  assert.equal(exported.body.knowledge.length, 1);
  assert.ok(exported.body.usageByMonth.length >= 1);
  assert.match(exported.headers['Content-Disposition'], /attachment/);

  const stranger = await M.User.create({ name: 'Staff', email: 'staff@example.test', password: 'x'.repeat(20), role: 'company' });
  const denied = fakeRes();
  await privacy.eraseData({ company, user: stranger, body: { confirm: 'ERASE' } }, denied);
  assert.equal(denied.statusCode, 403);
  const unconfirmed = fakeRes();
  await privacy.eraseData({ company, user: owner, body: { confirm: 'yes' } }, unconfirmed);
  assert.equal(unconfirmed.statusCode, 400);

  const erased = fakeRes();
  await privacy.eraseData({ company, user: owner, body: { confirm: 'erase' } }, erased);
  assert.equal(erased.statusCode, 200);
  assert.equal(await AiKnowledgeItem.countDocuments({ company: company._id }), 0);
  assert.equal(await AiUsage.countDocuments({ company: company._id }), 0);
  assert.equal((await M.Company.findById(company._id).lean()).aiSettings.mode, 'off');
  assert.ok(await M.ChatMessage.countDocuments({ company: company._id }) > 0, 'chats are kept');
});

test('team: invite, accept, seat limit, roles and chat assignment', async (t) => {
  if (skip(t)) return;
  const team = require('../src/controllers/teamController');
  const company = await M.Company.findOne({ slug: 'wa-plumbing' });
  const owner = await M.User.findById(company.owner);
  await M.User.deleteMany({ company: company._id, _id: { $ne: owner._id } });
  owner.company = company._id; await owner.save();
  const run = async (handler, req) => { const res = fakeRes(); res.end = () => res; res.cookie = () => res; await handler({ company, requestId: 't', params: {}, body: {}, ...req }, res); return res; };

  // Owner invites an agent; the free plan has 2 seats (owner + 1).
  const created = await run(team.createInvite, { user: owner, teamRole: 'owner', body: { email: 'Agent1@Example.test', teamRole: 'agent' } });
  assert.equal(created.statusCode, 201, JSON.stringify(created.body));
  const token = created.body.link.split('/join/')[1];
  assert.ok(token.length > 20);
  const full = await run(team.createInvite, { user: owner, teamRole: 'owner', body: { email: 'agent2@example.test' } });
  assert.equal(full.statusCode, 400);
  assert.equal(full.body.code, 'plan_limit');

  const view = await run(team.viewInvite, { params: { token } });
  assert.equal(view.body.invite.companyName, 'WA Plumbing');
  assert.equal((await run(team.viewInvite, { params: { token: 'wrong' } })).statusCode, 404);

  const accepted = await run(team.acceptInvite, { params: { token }, body: { name: 'Agent One', password: 'Long-enough1' } });
  assert.equal(accepted.statusCode, 201, JSON.stringify(accepted.body));
  const agent = await M.User.findOne({ email: 'agent1@example.test' });
  assert.equal(agent.teamRole, 'agent');
  assert.equal(String(agent.company), String(company._id));
  assert.equal((await run(team.acceptInvite, { params: { token }, body: { name: 'Again', password: 'Long-enough1' } })).statusCode, 404, 'one use only');

  // Role middleware: an agent cannot manage the team.
  const blocked = fakeRes();
  let passed = false;
  team.requireTeamRole('owner', 'manager')({ user: agent, company }, blocked, () => { passed = true; });
  assert.equal(passed, false);
  assert.equal(blocked.statusCode, 403);

  // Assignment: an agent may take a chat for themselves only.
  const booking = await M.Booking.findOne({ company: company._id, channel: 'whatsapp' });
  assert.equal((await run(team.assignChat, { user: agent, params: { bookingId: booking._id }, body: { userId: String(owner._id) } })).statusCode, 403);
  assert.equal((await run(team.assignChat, { user: agent, params: { bookingId: booking._id }, body: { userId: String(agent._id) } })).statusCode, 200);
  assert.equal(String((await M.Booking.findById(booking._id)).chatAssignee), String(agent._id));

  // Deactivating the agent signs them out and frees their chats.
  const off = await run(team.updateMember, { user: owner, teamRole: 'owner', params: { id: String(agent._id) }, body: { active: false } });
  assert.equal(off.statusCode, 200);
  const after = await M.User.findById(agent._id);
  assert.equal(after.status, 'suspended');
  assert.ok(after.sessionVersion > 1);
  assert.equal((await M.Booking.findById(booking._id)).chatAssignee, null);
});
