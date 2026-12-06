const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs/promises');

const { getAiConfig, resolveModel, aiStatus } = require('../src/ai/config');
const llm = require('../src/ai/llm');
const { toWireMessages, fromWireResponse, createOpenAiCompatibleProvider } = require('../src/ai/llm/openAiCompatible');
const { computeCost } = require('../src/ai/usage/ledger');
const queues = require('../src/queues');
const storage = require('../src/utils/storage');

// ------------------------------------------------------------------ config
test('AI is off by default and the kill switch reads AI_ENABLED', () => {
  assert.equal(getAiConfig({}).enabled, false);
  assert.equal(getAiConfig({ AI_ENABLED: 'true' }).enabled, true);
  assert.equal(getAiConfig({ AI_PROVIDER: 'nonsense' }).provider, 'groq');
  assert.equal(aiStatus({ AI_PROVIDER: 'groq' }).providerReady, false);
  assert.equal(aiStatus({ AI_PROVIDER: 'groq', GROQ_API_KEY: 'k' }).providerReady, true);
  assert.equal(JSON.stringify(aiStatus({ GROQ_API_KEY: 'secret-key' })).includes('secret-key'), false);
});

test('model resolution prefers request, then feature env, then provider default', () => {
  const env = { AI_PROVIDER: 'groq', AI_CHAT_MODEL: 'chat-m', AI_COPILOT_MODEL: 'copilot-m' };
  assert.equal(resolveModel('groq', { model: 'explicit' }, env), 'explicit');
  assert.equal(resolveModel('groq', { feature: 'copilot' }, env), 'copilot-m');
  assert.equal(resolveModel('groq', { feature: 'chat_reply' }, env), 'chat-m');
  assert.equal(resolveModel('gemini', {}, env), 'gemini-flash-lite-latest');
});

// ------------------------------------------------------------------ provider interface
test('fake provider answers through the interface even with AI disabled', async () => {
  llm.fakeProvider.reset();
  llm.fakeProvider.enqueue({ text: 'Salam! Biryani PKR 1,450 hai.' });
  const result = await llm.generate({ provider: 'fake', system: 'sys', messages: [{ role: 'user', content: 'biryani?' }] }, { AI_ENABLED: 'false' });
  assert.equal(result.text, 'Salam! Biryani PKR 1,450 hai.');
  assert.equal(result.provider, 'fake');
  assert.ok(result.usage.inputTokens > 0);
  assert.equal(llm.fakeProvider.calls.length, 1);
});

test('fake provider can script tool calls and rate limits', async () => {
  llm.fakeProvider.reset();
  llm.fakeProvider.enqueue({ toolCalls: [{ name: 'check_stock', arguments: { sku: 'PS5' } }] }, { rateLimited: true });
  const first = await llm.generate({ provider: 'fake', messages: [{ role: 'user', content: 'PS5?' }] });
  assert.equal(first.finishReason, 'tool_calls');
  assert.deepEqual(first.toolCalls[0].arguments, { sku: 'PS5' });
  const second = await llm.generate({ provider: 'fake', messages: [] });
  assert.equal(second.rateLimited, true);
});

test('kill switch blocks real providers without any network call', async () => {
  let called = false;
  llm.setProvider('groq', { generate: async () => { called = true; return { text: 'x' }; } });
  try {
    await assert.rejects(() => llm.generate({ messages: [] }, { AI_ENABLED: 'false', AI_PROVIDER: 'groq' }), { name: 'AiDisabledError' });
    assert.equal(called, false);
  } finally {
    llm.setProvider('groq', null);
  }
});

test('fallback provider is used only when the caller allows it', async () => {
  llm.setProvider('groq', { generate: async () => ({ rateLimited: true, retryAfterSeconds: 5 }) });
  llm.setProvider('gemini', { generate: async () => ({ text: 'from gemini', usage: { inputTokens: 1, outputTokens: 1 } }) });
  const env = { AI_ENABLED: 'true', AI_PROVIDER: 'groq', AI_FALLBACK_PROVIDER: 'gemini' };
  try {
    const noFallback = await llm.generate({ messages: [] }, env);
    assert.equal(noFallback.rateLimited, true);
    const withFallback = await llm.generate({ messages: [], allowFallback: true }, env);
    assert.equal(withFallback.text, 'from gemini');
    assert.equal(withFallback.provider, 'gemini');
  } finally {
    llm.setProvider('groq', null);
    llm.setProvider('gemini', null);
  }
});

test('OpenAI-compatible client maps tools, tool results and responses', async () => {
  const wire = toWireMessages('sys', [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'get_hours', arguments: { day: 'mon' } }] },
    { role: 'tool', toolCallId: 'c1', content: { open: '9am' } },
  ]);
  assert.equal(wire[0].role, 'system');
  assert.equal(wire[2].tool_calls[0].function.arguments, '{"day":"mon"}');
  assert.equal(wire[3].content, '{"open":"9am"}');

  const parsed = fromWireResponse({
    model: 'm', usage: { prompt_tokens: 10, completion_tokens: 3 },
    choices: [{ finish_reason: 'tool_calls', message: { content: null, tool_calls: [{ id: 't', function: { name: 'x', arguments: '{"a":1}' } }] } }],
  });
  assert.deepEqual(parsed.toolCalls[0], { id: 't', name: 'x', arguments: { a: 1 } });
  assert.deepEqual(parsed.usage, { inputTokens: 10, outputTokens: 3 });

  let sent;
  const provider = createOpenAiCompatibleProvider({
    name: 'groq', baseUrl: 'https://example.test/v1', apiKey: 'k',
    fetchImpl: async (url, init) => { sent = { url, body: JSON.parse(init.body), auth: init.headers.Authorization }; return new Response('', { status: 429, headers: { 'retry-after': '7' } }); },
  });
  const limited = await provider.generate({ model: 'm', messages: [{ role: 'user', content: 'q' }], tools: [{ name: 'x', description: 'd', parameters: { type: 'object', properties: {} } }] });
  assert.deepEqual(limited, { rateLimited: true, retryAfterSeconds: 7, model: 'm' });
  assert.equal(sent.url, 'https://example.test/v1/chat/completions');
  assert.equal(sent.auth, 'Bearer k');
  assert.equal(sent.body.tools[0].type, 'function');
  assert.equal(sent.body.tool_choice, 'auto');
});

// ------------------------------------------------------------------ ledger
test('ledger computes actual and equivalent paid cost from token counts', () => {
  const table = { m: { actual: { input: 0, output: 0 }, paid: { input: 0.5, output: 2 } } };
  assert.deepEqual(computeCost({ model: 'm', inputTokens: 1_000_000, outputTokens: 500_000 }, table), { costUsd: 0, equivalentCostUsd: 1.5 });
  assert.deepEqual(computeCost({ model: 'unknown', inputTokens: 999, outputTokens: 999 }, table), { costUsd: 0, equivalentCostUsd: 0 });
});

// ------------------------------------------------------------------ queue (memory driver)
test('memory queue processes a job enqueued before its processor registers', async () => {
  queues.resetForTests();
  assert.equal(queues.queueMode(), process.env.REDIS_URL ? 'redis' : 'memory');
  if (queues.queueMode() !== 'memory') return;
  const { id } = await queues.enqueue('ai', 'system.ping', { n: 1 });
  require('../src/workers/processors').registerAll();
  const result = await queues.waitForJob(id, 2000);
  assert.equal(result.pong, true);
  assert.deepEqual(result.received, { n: 1 });
});

test('memory queue retries with backoff and dedupes by jobId', async () => {
  queues.resetForTests();
  if (queues.queueMode() !== 'memory') return;
  let attempts = 0;
  queues.registerProcessors('ai', { flaky: async () => { attempts += 1; if (attempts < 3) throw new Error('boom'); return 'ok'; } });
  const first = await queues.enqueue('ai', 'flaky', {}, { jobId: 'same', backoffMs: 5 });
  const second = await queues.enqueue('ai', 'flaky', {}, { jobId: 'same', backoffMs: 5 });
  assert.equal(first.id, second.id);
  assert.equal(await queues.waitForJob('same', 2000), 'ok');
  assert.equal(attempts, 3);
  const stats = await queues.queueStats(['ai']);
  assert.equal(stats.ai.completed, 1);
  queues.resetForTests();
});

// ------------------------------------------------------------------ storage
test('storage keeps data URLs inline by default and writes files in local mode', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  const parsed = { data: png, mimeType: 'image/png', size: 8 };
  assert.equal(await storage.storeUpload(parsed, 'logos', {}), png);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dastak-storage-'));
  const env = { STORAGE_DRIVER: 'local', STORAGE_DIR: dir, PUBLIC_API_URL: 'https://api.example.test' };
  const url = await storage.storeUpload(parsed, 'logos', env);
  assert.match(url, /^https:\/\/api\.example\.test\/api\/uploads\/logos\/[a-f0-9]{32}\.png$/);
  const file = path.join(dir, url.split('/api/uploads/')[1]);
  assert.equal((await fs.readFile(file)).length > 0, true);
  // Saving the same URL again (e.g. an unchanged form) is accepted as-is.
  assert.equal(await storage.acceptImage(url, () => { throw new Error('should not validate'); }, 'logos', env), url);
  assert.equal(storage.isStoredUrl('https://evil.test/x.png', env), false);
  await fs.rm(dir, { recursive: true, force: true });
});
