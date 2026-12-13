// AI chat agent, knowledge base and Copilot against a real MongoDB, with the
// scripted fake model provider (no API key, no network). Skips when MongoDB
// is not running.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.AI_ENABLED = 'true';
process.env.AI_PROVIDER = 'fake';
process.env.EMBEDDING_PROVIDER = 'hash';
process.env.AI_DIGEST_SCHEDULER = 'false';

const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_ai_agent';
const llm = require('../src/ai/llm');
const fake = llm.fakeProvider;

let available = true;
let M = {};
let fx = {};

const skip = (t) => { if (!available) { t.skip('MongoDB is not running'); return true; } return false; };
let refCounter = 0;
const ref = () => `DST-TEST-${String(++refCounter).padStart(4, '0')}`;

async function makeCompany(name, extra = {}) {
  const owner = await M.User.create({ name: `${name} Owner`, email: `owner-${name.replace(/\W+/g, '').toLowerCase()}@example.test`, password: 'x'.repeat(20), role: 'company' });
  return M.Company.create({
    owner: owner._id,
    name, slug: name.toLowerCase().replace(/\W+/g, '-'), email: `${name.replace(/\W+/g, '').toLowerCase()}@example.test`, city: 'Lahore', approvalStatus: 'approved',
    aiSettings: { enabled: true, mode: 'ai_first', consentAt: new Date(), maxAiTurnsPerDay: 8, permissions: { createBookingDrafts: true } },
    ...extra,
  });
}

async function makeBooking(company, customer, extra = {}) {
  return M.Booking.create({
    reference: ref(), company: company._id, customer: customer?._id || null, customerName: customer?.name || 'Walk-in',
    serviceSnapshot: { name: 'AC Service', price: 3500 }, scheduledAt: new Date(), location: 'DHA Lahore', ...extra,
  });
}

test.before(async () => {
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 });
  } catch {
    available = false;
    return;
  }
  await mongoose.connection.dropDatabase();
  for (const name of ['Company', 'User', 'Service', 'Booking', 'ChatMessage', 'Technician', 'Review', 'Inventory', 'AiConversationState', 'AiKnowledgeItem', 'AiKnowledgeChunk', 'AiKnowledgeGap', 'Notification', 'AiUsage']) {
    M[name] = require(`../src/models/${name}`);
  }
  await M.AiKnowledgeChunk.syncIndexes();
  const alpha = await makeCompany('Alpha Cooling');
  const beta = await makeCompany('Beta Foods');
  const customer = await M.User.create({ name: 'Sara Khan', email: 'sara@example.test', password: 'x'.repeat(20), role: 'customer' });
  const other = await M.User.create({ name: 'Ali Raza', email: 'ali@example.test', password: 'x'.repeat(20), role: 'customer' });
  await M.Service.create([
    { company: alpha._id, serviceId: 'S1', name: 'AC Service', category: 'AC', price: 3500, status: 'Active' },
    { company: alpha._id, serviceId: 'S2', name: 'AC Gas Refill', category: 'AC', price: 6000, status: 'Active' },
    { company: beta._id, serviceId: 'S1', name: 'Secret AC Deal', category: 'AC', price: 99, status: 'Active' },
  ]);
  const ahmed = await M.Technician.create({ company: alpha._id, techId: 'T1', name: 'Ahmed Ali', status: 'Available', skills: ['AC'] });
  await M.Technician.create({ company: beta._id, techId: 'T1', name: 'Beta Cook', status: 'Available' });
  fx = { alpha, beta, customer, other, ahmed };
});

test.after(async () => {
  if (!available) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test.beforeEach(() => fake.reset());

// ------------------------------------------------------------------ tools: tenant isolation
test('customer tools only see this business and this customer', async (t) => {
  if (skip(t)) return;
  const { toolsFor, runTool } = require('../src/ai/chatAgent/tools');
  const mine = await makeBooking(fx.alpha, fx.customer);
  await makeBooking(fx.alpha, fx.other);
  await makeBooking(fx.beta, fx.customer);
  const ctx = { company: fx.alpha, booking: mine, customerId: fx.customer._id, sources: [], groundedNumbers: new Set() };
  const tools = toolsFor(ctx);

  const catalogue = await runTool(tools, { name: 'search_catalogue', arguments: { query: 'AC' } }, ctx);
  assert.equal(catalogue.ok, true);
  assert.deepEqual(catalogue.result.results.map((row) => row.name).sort(), ['AC Gas Refill', 'AC Service']);
  assert.ok(ctx.groundedNumbers.has(3500));
  assert.equal(ctx.groundedNumbers.has(99), false);

  const bookings = await runTool(tools, { name: 'get_my_bookings', arguments: {} }, ctx);
  assert.equal(bookings.ok, true);
  const refs = JSON.stringify(bookings.result);
  assert.ok(refs.includes(mine.reference));
  assert.equal((refs.match(/DST-TEST-/g) || []).length, 1, 'other customers and other businesses are hidden');

  // A model cannot widen the scope through arguments: unknown keys are ignored / rejected.
  const sneaky = await runTool(tools, { name: 'search_catalogue', arguments: { query: 'Secret', companyId: String(fx.beta._id) } }, ctx);
  assert.equal(sneaky.ok, true);
  assert.equal(sneaky.result.results.length, 0);

  // Without a customer (owner's test console) booking tools are not offered.
  assert.equal(toolsFor({ ...ctx, customerId: null }).some((tool) => tool.name === 'get_my_bookings'), false);
});

// ------------------------------------------------------------------ chat.reply job
async function chatWith(text, company = fx.alpha) {
  const booking = await makeBooking(company, fx.customer);
  await M.ChatMessage.create({ booking: booking._id, company: company._id, customer: fx.customer._id, sender: fx.customer._id, senderRole: 'customer', text });
  return booking;
}

test('AI answers with a grounded price, tool trace and usage', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('AC service kitne ki hai?');
  fake.enqueue({ toolCalls: [{ name: 'search_catalogue', arguments: { query: 'AC service' } }] }, { text: 'AC Service PKR 3,500 ki hai.' });
  const result = await processReplyJob({ id: 'job-1', data: { bookingId: String(booking._id) } });
  assert.equal(result.handled, true);
  assert.equal(result.sent, 'ai');
  const reply = await M.ChatMessage.findOne({ booking: booking._id, senderRole: 'ai' }).lean();
  assert.equal(reply.text, 'AC Service PKR 3,500 ki hai.');
  assert.equal(reply.aiMeta.kind, 'reply');
  assert.equal(reply.aiMeta.toolCalls[0].name, 'search_catalogue');
  assert.equal(reply.aiMeta.guardrail.passed, true);
  const state = await M.AiConversationState.findOne({ booking: booking._id }).lean();
  assert.equal(state.mode, 'ai');
  assert.equal(state.aiTurnsToday, 1);
  assert.ok(await M.AiUsage.countDocuments({ booking: booking._id, feature: 'chat_reply' }) >= 2);
  // The system prompt carries the company name and the tools the model may use.
  assert.match(fake.calls[0].system, /Alpha Cooling/);
  assert.ok(fake.calls[0].tools.some((tool) => tool.name === 'search_catalogue'));
});

test('an invented price is rewritten once, then handed to a person', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const { FALLBACK_TEXT } = require('../src/ai/chatAgent/orchestrator');
  const booking = await chatWith('cheapest AC service?');
  fake.enqueue({ text: 'Only PKR 999 today!' }, { text: 'Fine, PKR 1,000 then.' });
  await processReplyJob({ id: 'job-2', data: { bookingId: String(booking._id) } });
  const messages = await M.ChatMessage.find({ booking: booking._id }).sort({ createdAt: 1 }).lean();
  const ai = messages.find((message) => message.senderRole === 'ai');
  assert.equal(ai.text, FALLBACK_TEXT);
  assert.equal(ai.aiMeta.guardrail.passed, false);
  assert.ok(messages.some((message) => message.senderRole === 'system' && message.aiMeta?.kind === 'handoff'));
  const state = await M.AiConversationState.findOne({ booking: booking._id }).lean();
  assert.equal(state.mode, 'handoff_pending');
  assert.ok(await M.Notification.exists({ recipientCompany: fx.alpha._id, type: 'ai', referenceId: booking.reference }));
});

test('booking draft card is attached when the model prepares one', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('Book AC gas refill for tomorrow evening');
  fake.enqueue({ toolCalls: [{ name: 'create_booking_draft', arguments: { serviceName: 'AC Gas Refill', preferredTime: 'tomorrow evening' } }] }, { text: 'Tap "Book this" to confirm AC Gas Refill (PKR 6,000).' });
  await processReplyJob({ id: 'job-3', data: { bookingId: String(booking._id) } });
  const ai = await M.ChatMessage.findOne({ booking: booking._id, senderRole: 'ai' }).lean();
  assert.equal(ai.bookingDraft.serviceName, 'AC Gas Refill');
  assert.equal(ai.bookingDraft.pricePKR, 6000);
  assert.equal(ai.bookingDraft.preferredTime, 'tomorrow evening');
});

test('without a usable model the away message is sent once', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('hello?');
  process.env.AI_ENABLED = 'false';
  process.env.AI_PROVIDER = 'groq';
  try {
    const first = await processReplyJob({ id: 'job-4', data: { bookingId: String(booking._id) } });
    assert.equal(first.sent, 'away');
    assert.equal(first.reason, 'ai_unavailable');
    await M.ChatMessage.create({ booking: booking._id, company: fx.alpha._id, customer: fx.customer._id, sender: fx.customer._id, senderRole: 'customer', text: 'anyone?' });
    const second = await processReplyJob({ id: 'job-5', data: { bookingId: String(booking._id) } });
    assert.equal(second.skipped, 'away_already_sent');
  } finally {
    process.env.AI_ENABLED = 'true';
    process.env.AI_PROVIDER = 'fake';
  }
  assert.equal(await M.ChatMessage.countDocuments({ booking: booking._id, 'aiMeta.kind': 'away' }), 1);
  assert.equal(fake.calls.length, 0);
});

test('without a model, a price question is answered from this company\'s catalogue only', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('AC gas refill kitne ka hai?');
  process.env.AI_ENABLED = 'false';
  process.env.AI_PROVIDER = 'groq';
  try {
    const result = await processReplyJob({ id: 'job-off-1', data: { bookingId: String(booking._id) } });
    assert.equal(result.sent, 'away');
    assert.equal(result.answered, 'price');
  } finally {
    process.env.AI_ENABLED = 'true';
    process.env.AI_PROVIDER = 'fake';
  }
  const reply = await M.ChatMessage.findOne({ booking: booking._id, 'aiMeta.kind': 'offline_reply' }).lean();
  assert.ok(reply, 'an offline answer was posted');
  assert.match(reply.text, /AC Gas Refill: PKR 6,000/);
  assert.doesNotMatch(reply.text, /Secret AC Deal/, 'never another company\'s items');
  assert.equal(fake.calls.length, 0);
});

test('abusive messages pause the conversation without a model call', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('you bastard answer me');
  const result = await processReplyJob({ id: 'job-6', data: { bookingId: String(booking._id) } });
  assert.equal(result.paused, true);
  assert.equal((await M.AiConversationState.findOne({ booking: booking._id }).lean()).mode, 'paused');
  assert.equal(fake.calls.length, 0);
});

test('a human reply in the meantime means the AI stays quiet', async (t) => {
  if (skip(t)) return;
  const { processReplyJob } = require('../src/ai/chatAgent');
  const booking = await chatWith('is anyone there');
  await M.ChatMessage.create({ booking: booking._id, company: fx.alpha._id, customer: fx.customer._id, sender: fx.alpha.owner, senderRole: 'company', text: 'Yes, Ahmed here' });
  const result = await processReplyJob({ id: 'job-7', data: { bookingId: String(booking._id) } });
  assert.equal(result.skipped, 'already_answered');
  assert.equal(fake.calls.length, 0);
});

test('customer view never includes AI internals', async (t) => {
  if (skip(t)) return;
  const { forViewer } = require('../src/ai/chatAgent');
  const message = { text: 'hi', senderRole: 'ai', aiMeta: { kind: 'reply', toolCalls: [{ name: 'x' }], model: 'm' }, feedback: { rating: 'down' } };
  const customerView = forViewer(message, 'customer');
  assert.equal(JSON.stringify(customerView).includes('toolCalls'), false);
  assert.equal(customerView.feedback, undefined);
  assert.ok(forViewer(message, 'company').aiMeta.toolCalls);
});

// ------------------------------------------------------------------ knowledge base
test('knowledge items are indexed and retrieved per business only', async (t) => {
  if (skip(t)) return;
  const { ingestItem } = require('../src/ai/rag/indexer');
  const { retrieve } = require('../src/ai/rag/retriever');
  const item = await M.AiKnowledgeItem.create({ company: fx.alpha._id, type: 'faq', question: 'Do you give warranty on gas refill?', answer: 'Yes, 30 days warranty on every AC gas refill.' });
  await M.AiKnowledgeItem.create({ company: fx.beta._id, type: 'faq', question: 'Do you give warranty?', answer: 'Beta gives 5 years warranty.' });
  const result = await ingestItem(item._id);
  assert.equal(result.status, 'ready');
  const hits = await retrieve({ companyId: fx.alpha._id, query: 'warranty on gas refill', limit: 4 });
  assert.ok(hits.length >= 1);
  assert.match(hits[0].text, /30 days/);
  assert.equal(hits.some((hit) => /Beta/.test(hit.text)), false);
});

// ------------------------------------------------------------------ Copilot
test('Copilot reads company data and proposes, never writes', async (t) => {
  if (skip(t)) return;
  const { runCopilot } = require('../src/ai/copilot');
  const pending = await makeBooking(fx.alpha, fx.customer);
  const foreign = await makeBooking(fx.beta, fx.customer);
  fake.enqueue(
    { toolCalls: [{ name: 'get_staff_workload', arguments: {} }, { name: 'propose_assignment', arguments: { reference: foreign.reference } }] },
    { toolCalls: [{ name: 'propose_assignment', arguments: { reference: pending.reference, staffName: 'Ahmed' } }] },
    { text: `Assign **Ahmed Ali** to **${pending.reference}**?` },
  );
  const result = await runCopilot({ company: fx.alpha, prompt: 'who should take the newest job?' });
  assert.match(result.reply, /Ahmed Ali/);
  assert.equal(result.data.actionType, 'CONFIRM_ASSIGNMENT');
  assert.equal(result.data.bookingId, String(pending._id));
  assert.equal(result.data.technicianId, String(fx.ahmed._id));
  // The workload tool only listed this company's staff.
  const workload = fake.calls[1].messages.find((message) => message.role === 'tool');
  assert.equal(JSON.stringify(workload.content).includes('Beta Cook'), false);
  // The foreign booking could not be proposed and nothing was written.
  assert.equal((await M.Booking.findById(foreign._id).lean()).status, 'Pending');
  assert.equal((await M.Booking.findById(pending._id).lean()).technician, null);
});

test('Copilot KPIs come from the database', async (t) => {
  if (skip(t)) return;
  const { COPILOT_TOOLS } = require('../src/ai/copilot/tools');
  const { runTool } = require('../src/ai/chatAgent/tools');
  const ctx = { companyId: fx.alpha._id, proposals: [], groundedNumbers: new Set() };
  const out = await runTool(COPILOT_TOOLS, { name: 'get_kpis', arguments: { days: 30 } }, ctx);
  assert.equal(out.ok, true);
  const total = await M.Booking.countDocuments({ company: fx.alpha._id });
  assert.equal(Object.values(out.result.bookingsByStatus).reduce((sum, value) => sum + value, 0), total);
});

// ------------------------------------------------------------------ digest
test('daily digest counts and is sent once a day', async (t) => {
  if (skip(t)) return;
  const digest = require('../src/ai/copilot/digest');
  await M.Inventory.create({ company: fx.alpha._id, sku: 'GAS1', name: 'R410 Gas', quantity: 1, reorderLevel: 5 });
  const built = await digest.buildDigest(fx.alpha);
  assert.equal(built.counts.lowStock, 1);
  assert.ok(built.lines.some((line) => line.includes('R410 Gas')));
  await M.Company.updateOne({ _id: fx.alpha._id }, { $set: { 'aiSettings.digest.enabled': true, 'aiSettings.digest.hour': 0 } });
  assert.equal(await digest.tick(), 1);
  assert.equal(await digest.tick(), 0, 'second tick on the same day does nothing');
  const queues = require('../src/queues');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(await M.Notification.exists({ recipientCompany: fx.alpha._id, title: /Daily digest/ }) || queues.queueMode() === 'memory');
});

// ------------------------------------------------------------------ fixes found with the real model (2026-12-07)
test('catalogue search ignores a wrong product/service guess', async (t) => {
  if (skip(t)) return;
  const { runAgentTurn } = require('../src/ai/chatAgent/orchestrator');
  fake.enqueue({ toolCalls: [{ name: 'search_catalogue', arguments: { query: 'AC service', kind: 'product' } }] }, { text: 'AC Service PKR 3,500 hai.' });
  const turn = await runAgentTurn({ company: fx.alpha, booking: { _id: null }, customerId: fx.customer._id, history: [{ role: 'user', content: 'AC service?' }], availability: { openNow: false } });
  const toolResult = JSON.stringify(fake.calls[1].messages.find((message) => message.role === 'tool').content);
  assert.match(toolResult, /3500/);
  assert.equal(turn.guardrail.passed, true);
});

test('a reply that promises a person always notifies the team', async (t) => {
  if (skip(t)) return;
  const { runAgentTurn } = require('../src/ai/chatAgent/orchestrator');
  const ask = (content) => runAgentTurn({ company: fx.alpha, booking: { _id: null }, customerId: fx.customer._id, history: [{ role: 'user', content }], availability: { openNow: false } });
  fake.enqueue({ text: 'Sure! A team member will get back to you shortly.' });
  assert.equal((await ask('Do you fix fridges?')).handoff?.reason, 'ai_promised_person');
  fake.enqueue({ text: 'Maaf kijiye, mere paas yeh maloomat nahi.\n\n**Requesting a human agent...**' });
  const narrated = await ask('fridge theek karte ho?');
  assert.equal(narrated.handoff?.reason, 'ai_promised_person');
  assert.doesNotMatch(narrated.text, /Requesting/);
  fake.enqueue({ text: 'AC Service is our main service. Would you like to book it?' });
  assert.equal((await ask('What do you do?')).handoff, null);
});

test('the model is told which language the customer wrote in', async (t) => {
  if (skip(t)) return;
  const { runAgentTurn } = require('../src/ai/chatAgent/orchestrator');
  fake.enqueue({ text: 'ok' }, { text: 'ok' });
  await runAgentTurn({ company: fx.alpha, booking: { _id: null }, customerId: fx.customer._id, history: [{ role: 'user', content: 'I want a refund' }], availability: { openNow: false } });
  assert.match(fake.calls[0].system, /latest message is in English/);
  await runAgentTurn({ company: fx.alpha, booking: { _id: null }, customerId: fx.customer._id, history: [{ role: 'user', content: 'refund chahiye bhai' }], availability: { openNow: false } });
  assert.match(fake.calls[1].system, /latest message is in Roman Urdu/);
});
