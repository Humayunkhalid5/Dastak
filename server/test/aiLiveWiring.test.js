// Phase 0 + Phase 1 wiring over real HTTP: a local server speaks the
// OpenAI-compatible API that Groq and Gemini use, so the real provider client
// (not the fake provider) is exercised end to end without API keys or quota.
// Covers: auth header, model, tool round trip, usage ledger, 429 handling,
// Gemini fallback rules, kill switch, and the chat agent posting a reply.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mongoose = require('mongoose');

const requests = [];
const script = { groq: [], gemini: [] };
let server;

function respond(res, step) {
  if (step.status && step.status !== 200) {
    res.writeHead(step.status, { 'Content-Type': 'application/json', ...(step.retryAfter ? { 'Retry-After': String(step.retryAfter) } : {}) });
    res.end(JSON.stringify({ error: { message: step.message || 'error' } }));
    return;
  }
  const message = step.toolCalls
    ? { role: 'assistant', content: null, tool_calls: step.toolCalls.map((call, i) => ({ id: `call_${i}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }
    : { role: 'assistant', content: step.text };
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ id: 'cmpl', model: step.model || 'openai/gpt-oss-120b', choices: [{ index: 0, message, finish_reason: step.toolCalls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 120, completion_tokens: 30 } }));
}

test.before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const provider = req.url.startsWith('/groq') ? 'groq' : 'gemini';
      requests.push({ provider, url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') });
      respond(res, script[provider].shift() || { text: 'ok' });
    });
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const base = `http://127.0.0.1:${server.address().port}`;
  Object.assign(process.env, {
    AI_ENABLED: 'true', AI_PROVIDER: 'groq', AI_FALLBACK_PROVIDER: 'gemini',
    GROQ_API_KEY: 'test-groq-key', GEMINI_API_KEY: 'test-gemini-key',
    GROQ_BASE_URL: `${base}/groq`, GEMINI_BASE_URL: `${base}/gemini`,
    EMBEDDING_PROVIDER: 'hash', AI_DIGEST_SCHEDULER: 'false', ML_TRAIN_SCHEDULER: 'false',
  });
});

test.after(async () => { server?.close(); });

const reset = () => { requests.length = 0; script.groq.length = 0; script.gemini.length = 0; };

test('groq client sends key, model and tools over HTTP and parses tool calls', async () => {
  reset();
  const llm = require('../src/ai/llm');
  script.groq.push({ toolCalls: [{ name: 'search_catalogue', arguments: { query: 'AC' } }] });
  const result = await llm.generate({ feature: 'chat_reply', system: 'You help.', messages: [{ role: 'user', content: 'AC?' }], tools: [{ name: 'search_catalogue', description: 'find', parameters: { type: 'object', properties: { query: { type: 'string' } } } }] });
  assert.equal(result.provider, 'groq');
  assert.equal(result.toolCalls[0].name, 'search_catalogue');
  assert.deepEqual(result.toolCalls[0].arguments, { query: 'AC' });
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 30 });
  const sent = requests[0];
  assert.equal(sent.url, '/groq/chat/completions');
  assert.equal(sent.auth, 'Bearer test-groq-key');
  assert.equal(sent.body.model, 'openai/gpt-oss-120b');
  assert.equal(sent.body.messages[0].role, 'system');
  assert.equal(sent.body.tools[0].function.name, 'search_catalogue');
});

test('429 from groq: customer chats stay on groq, staff tools fall back to gemini', async () => {
  reset();
  const llm = require('../src/ai/llm');
  script.groq.push({ status: 429, retryAfter: 12 });
  const chat = await llm.generate({ feature: 'chat_reply', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(chat.rateLimited, true);
  assert.equal(chat.retryAfterSeconds, 12);
  assert.equal(requests.filter((r) => r.provider === 'gemini').length, 0, 'customer chat never goes to gemini');

  script.groq.push({ status: 429 });
  script.gemini.push({ text: 'from gemini', model: 'gemini-flash-lite-latest' });
  const staff = await llm.generate({ feature: 'copilot', messages: [{ role: 'user', content: 'hi' }], allowFallback: true });
  assert.equal(staff.provider, 'gemini');
  assert.equal(staff.text, 'from gemini');
  assert.equal(requests.at(-1).auth, 'Bearer test-gemini-key');

  script.groq.push({ status: 503, message: 'overloaded' });
  script.gemini.push({ text: 'recovered' });
  assert.equal((await llm.generate({ feature: 'copilot', messages: [{ role: 'user', content: 'x' }], allowFallback: true })).text, 'recovered');
  script.groq.push({ status: 400, message: 'bad request' });
  await assert.rejects(() => llm.generate({ feature: 'copilot', messages: [{ role: 'user', content: 'x' }], allowFallback: true }), /400/);
});

test('daily free budget used up: same-provider backup model answers; too-large requests are errors', async () => {
  reset();
  const llm = require('../src/ai/llm');
  script.groq.push({ status: 429, message: 'Rate limit reached for model on tokens per day (TPD): Limit 200000, Used 199900' });
  script.groq.push({ text: 'from backup', model: 'openai/gpt-oss-20b' });
  const chat = await llm.generate({ feature: 'chat_reply', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(chat.text, 'from backup');
  assert.equal(chat.provider, 'groq');
  assert.equal(requests[1].body.model, 'openai/gpt-oss-20b');
  assert.equal(requests.filter((r) => r.provider === 'gemini').length, 0, 'customer chat still never goes to gemini');

  reset();
  script.groq.push({ status: 429, message: 'tokens per minute (TPM)' });
  const minute = await llm.generate({ feature: 'chat_reply', messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(minute.rateLimited, true);
  assert.equal(requests.length, 1, 'per-minute limits wait instead of switching model');

  reset();
  script.groq.push({ status: 413, message: 'Request too large for model' });
  await assert.rejects(() => llm.generate({ feature: 'chat_reply', messages: [{ role: 'user', content: 'hi' }] }), /too large/);
});

test('kill switch: AI_ENABLED=false makes no HTTP call', async () => {
  reset();
  const llm = require('../src/ai/llm');
  process.env.AI_ENABLED = 'false';
  try {
    await assert.rejects(() => llm.generate({ feature: 'chat_reply', messages: [{ role: 'user', content: 'hi' }] }), { name: 'AiDisabledError' });
    assert.equal(requests.length, 0);
  } finally { process.env.AI_ENABLED = 'true'; }
});

// ------------------------------------------------------------------ DB: full chat turn
const uri = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_test_ai_wiring';
let available = true;

test('customer message at night: AI answers through the HTTP provider, usage is recorded', async (t) => {
  try { await mongoose.connect(uri, { serverSelectionTimeoutMS: 1500 }); } catch { available = false; }
  if (!available) { t.skip('MongoDB is not running'); return; }
  await mongoose.connection.dropDatabase();
  const M = Object.fromEntries(['User', 'Company', 'Service', 'Booking', 'ChatMessage', 'AiConversationState', 'AiUsage'].map((name) => [name, require(`../src/models/${name}`)]));
  try {
    reset();
    const owner = await M.User.create({ name: 'Owner', email: 'owner@wiring.test', password: 'x'.repeat(20), role: 'company' });
    const company = await M.Company.create({
      owner: owner._id, name: 'Wiring Cooling', slug: 'wiring-cooling', email: 'w@wiring.test', city: 'Lahore', approvalStatus: 'approved',
      aiSettings: { enabled: true, mode: 'when_unavailable', consentAt: new Date(), businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, open: '10:00', close: '22:00' })) },
    });
    const customer = await M.User.create({ name: 'Sara', email: 'sara@wiring.test', password: 'x'.repeat(20), role: 'customer' });
    await M.Service.create({ company: company._id, serviceId: 'S1', name: 'AC Service', category: 'AC', price: 3500, status: 'Active' });
    const booking = await M.Booking.create({ reference: 'DST-WIRE-1', company: company._id, customer: customer._id, customerName: 'Sara', serviceSnapshot: { name: 'General company inquiry', category: 'Inquiry', price: 0 }, scheduledAt: new Date(), location: 'Lahore' });
    await M.ChatMessage.create({ booking: booking._id, company: company._id, customer: customer._id, sender: customer._id, senderRole: 'customer', text: 'AC service kitne ki hai?' });

    script.groq.push({ toolCalls: [{ name: 'search_catalogue', arguments: { query: 'AC service' } }] }, { text: 'AC Service PKR 3,500 ki hai. Book karna ho to bata dein.' });
    const { processReplyJob } = require('../src/ai/chatAgent');
    const night = new Date('2026-12-07T18:30:00Z'); // 23:30 in Lahore: closed
    const result = await processReplyJob({ id: 'wire-1', data: { bookingId: String(booking._id) } }, { now: night });
    assert.equal(result.sent, 'ai', JSON.stringify(result));
    const reply = await M.ChatMessage.findOne({ booking: booking._id, senderRole: 'ai' }).lean();
    assert.match(reply.text, /3,500/);
    assert.equal(reply.aiMeta.provider, 'groq');
    assert.equal(reply.aiMeta.guardrail.passed, true);
    // Two HTTP calls: tool request, then the answer with the tool result.
    assert.equal(requests.length, 2);
    const toolMessage = requests[1].body.messages.find((message) => message.role === 'tool');
    assert.match(toolMessage.content, /3500/);
    assert.match(requests[0].body.messages[0].content, /Wiring Cooling/);
    const usage = await M.AiUsage.find({ booking: booking._id }).lean();
    assert.equal(usage.length, 2);
    assert.equal(usage[0].provider, 'groq');
    assert.equal(usage[0].inputTokens, 120);
  } finally {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('gemini gets thought signatures back on tool calls (its own, or a placeholder for groq-made calls)', () => {
  const { toWireMessages, fromWireResponse } = require('../src/ai/llm/openAiCompatible');
  const parsed = fromWireResponse({ choices: [{ message: { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: '{}' }, extra_content: { google: { thought_signature: 'sig-abc' } } }] } }] });
  const history = [{ role: 'assistant', content: '', toolCalls: parsed.toolCalls }, { role: 'assistant', content: '', toolCalls: [{ id: 'g1', name: 'x', arguments: {} }, { id: 'g2', name: 'y', arguments: {} }] }];
  const gemini = toWireMessages('', history, { provider: 'gemini' });
  assert.equal(gemini[0].tool_calls[0].extra_content.google.thought_signature, 'sig-abc');
  assert.equal(gemini[1].tool_calls[0].extra_content.google.thought_signature, 'skip_thought_signature_validator');
  assert.equal(gemini[1].tool_calls[1].extra_content, undefined);
  const groq = toWireMessages('', history, { provider: 'groq' });
  assert.equal('extra_content' in groq[0].tool_calls[0], false, 'groq never receives the Google-only field');
});
