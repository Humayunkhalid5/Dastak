// One small HTTP client for every provider that speaks the OpenAI chat
// completions format. Groq and Gemini both do, so no vendor SDK is needed.
//
// Request (provider-neutral, see ./index.js):
//   { system, messages: [{ role, content, toolCalls?, toolCallId? }], tools: [{ name, description, parameters }],
//     model, maxTokens, temperature, signal }
// Response:
//   { text, toolCalls: [{ id, name, arguments }], finishReason, usage: { inputTokens, outputTokens }, model }
//   or { rateLimited: true, retryAfterSeconds } on HTTP 429 (free-tier limit reached).

class ProviderError extends Error {
  constructor(message, { provider, status, retryable = false } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = status;
    this.retryable = retryable;
  }
}

// Gemini 3 models sign their tool calls (extra_content.google.thought_signature)
// and reject a history whose tool calls lack one. Real signatures are passed
// back; tool calls written by another provider (Groq, before a fallback) get
// Google's documented placeholder so the conversation stays valid.
const SKIP_SIGNATURE = 'skip_thought_signature_validator';

function toWireMessages(system, messages = [], { provider } = {}) {
  const wire = system ? [{ role: 'system', content: system }] : [];
  for (const message of messages) {
    if (message.role === 'tool') {
      wire.push({ role: 'tool', tool_call_id: message.toolCallId, content: typeof message.content === 'string' ? message.content : JSON.stringify(message.content) });
    } else if (message.role === 'assistant' && message.toolCalls?.length) {
      wire.push({
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map((call, index) => ({
          id: call.id,
          type: 'function',
          ...(provider === 'gemini' ? { extra_content: call.extraContent || (index === 0 ? { google: { thought_signature: SKIP_SIGNATURE } } : undefined) } : {}),
          function: { name: call.name, arguments: typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments || {}) },
        })),
      });
    } else {
      wire.push({ role: message.role, content: message.content });
    }
  }
  return wire;
}

function toWireTools(tools) {
  if (!tools?.length) return undefined;
  return tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.parameters || { type: 'object', properties: {} } },
  }));
}

function parseArguments(raw) {
  if (raw && typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return { __invalidJson: String(raw) };
  }
}

function fromWireResponse(data) {
  const choice = data.choices?.[0] || {};
  const message = choice.message || {};
  return {
    text: message.content || '',
    toolCalls: (message.tool_calls || []).map((call) => ({ id: call.id, name: call.function?.name, arguments: parseArguments(call.function?.arguments), ...(call.extra_content ? { extraContent: call.extra_content } : {}) })),
    finishReason: choice.finish_reason || null,
    usage: { inputTokens: data.usage?.prompt_tokens || 0, outputTokens: data.usage?.completion_tokens || 0 },
    model: data.model,
  };
}

function createOpenAiCompatibleProvider({ name, baseUrl, apiKey, timeoutMs = 30_000, fetchImpl = globalThis.fetch }) {
  return {
    name,
    async generate({ system, messages, tools, model, maxTokens = 1024, temperature, signal }) {
      if (!apiKey) throw new ProviderError(`${name} API key is not set`, { provider: name });
      if (!model) throw new ProviderError(`No model configured for ${name}; set AI_CHAT_MODEL`, { provider: name });
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          ...(temperature === undefined ? {} : { temperature }),
          messages: toWireMessages(system, messages, { provider: name }),
          tools: toWireTools(tools),
          ...(tools?.length ? { tool_choice: 'auto' } : {}),
        }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (response.status === 429 || response.status === 413) {
        const body = await response.text().catch(() => '');
        // A single request bigger than the per-minute token budget never succeeds: waiting would loop forever.
        if (response.status === 413 || /request too large|reduce your message size/i.test(body)) {
          throw new ProviderError(`${name} request too large: ${body.slice(0, 300)}`, { provider: name, status: 413, retryable: false });
        }
        const retryAfterSeconds = Number(response.headers.get('retry-after')) || 30;
        if (process.env.AI_TRACE_TOOLS === '1') console.warn(`[llm] ${name} 429: ${body.slice(0, 200)}`);
        // Daily caps (tokens or requests per day) do not clear in a minute, unlike per-minute caps.
        const dailyLimit = /per day|\(TPD\)|\(RPD\)|PerDay/i.test(body);
        return { rateLimited: true, retryAfterSeconds, model, ...(dailyLimit ? { dailyLimit: true } : {}) };
      }
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        throw new ProviderError(`${name} returned ${response.status}: ${body.slice(0, 300)}`, {
          provider: name, status: response.status, retryable: response.status >= 500,
        });
      }
      return fromWireResponse(await response.json());
    },
  };
}

module.exports = { createOpenAiCompatibleProvider, ProviderError, toWireMessages, toWireTools, fromWireResponse };
