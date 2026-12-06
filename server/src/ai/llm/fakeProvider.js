// Scripted provider for tests, evals and local runs without an API key.
// It never calls the network, so it works with AI_ENABLED=false.
//
//   fakeProvider.enqueue({ text: 'Hi' });                       // next reply
//   fakeProvider.enqueue({ toolCalls: [{ name: 'check_stock', arguments: { sku: 'A1' } }] });
//   fakeProvider.enqueue((request) => ({ text: `echo ${request.messages.at(-1).content}` }));
//   fakeProvider.calls  // every request it received
//   fakeProvider.reset()

const script = [];
const calls = [];

function enqueue(...responses) {
  script.push(...responses);
}

function reset() {
  script.length = 0;
  calls.length = 0;
}

function estimateTokens(value) {
  return Math.ceil(String(value || '').length / 4);
}

async function generate(request) {
  calls.push(request);
  const next = script.shift();
  const scripted = typeof next === 'function' ? await next(request) : next;
  const lastUser = [...(request.messages || [])].reverse().find((message) => message.role === 'user');
  const response = scripted || { text: `Fake reply to: ${String(lastUser?.content || '').slice(0, 200)}` };
  if (response.rateLimited) return { rateLimited: true, retryAfterSeconds: response.retryAfterSeconds || 1, model: 'fake-1' };
  if (response.error) throw response.error;
  const toolCalls = (response.toolCalls || []).map((call, index) => ({ id: call.id || `fake_call_${calls.length}_${index}`, name: call.name, arguments: call.arguments || {} }));
  const promptText = `${request.system || ''}${(request.messages || []).map((message) => message.content || '').join('')}`;
  return {
    text: response.text || '',
    toolCalls,
    finishReason: toolCalls.length ? 'tool_calls' : 'stop',
    usage: response.usage || { inputTokens: estimateTokens(promptText), outputTokens: estimateTokens(response.text) },
    model: request.model || 'fake-1',
  };
}

module.exports = { name: 'fake', generate, enqueue, reset, calls };
