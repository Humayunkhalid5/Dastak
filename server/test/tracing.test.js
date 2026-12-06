// Phase 5.1: tracing is off without an endpoint; with one, a model call and the
// HTTP request it serves are exported as spans (GenAI attributes, no prompt text).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');

test('model calls become GenAI spans sent to the OTLP endpoint; prompts are not exported', async () => {
  const bodies = [];
  const collector = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => { bodies.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') }); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); });
  });
  await new Promise((resolve) => collector.listen(0, '127.0.0.1', resolve));
  const tracing = require('../src/observability/tracing');
  assert.equal(tracing.startTracing('dastak-test'), null, 'off without OTEL_EXPORTER_OTLP_ENDPOINT');

  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${collector.address().port}`;
  process.env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
  const sdk = tracing.startTracing('dastak-test');
  assert.ok(sdk);
  const llm = require('../src/ai/llm');
  const result = await llm.generate({ feature: 'chat_reply', provider: 'fake', messages: [{ role: 'user', content: 'SECRET-PROMPT-TEXT' }] });
  assert.ok(result);
  await sdk.shutdown();
  collector.close();
  const exported = bodies.filter((entry) => entry.url === '/v1/traces').map((entry) => entry.body).join('\n');
  assert.match(exported, /gen_ai\.request\.model/);
  assert.match(exported, /dastak-test/);
  assert.doesNotMatch(exported, /SECRET-PROMPT-TEXT/);
});
