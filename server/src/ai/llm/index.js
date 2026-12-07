// The only way the app talks to a language model.
//
// Controllers and workers call `generate()`; nothing else imports a provider.
// Providers: fake (tests), groq (default, free tier), gemini (free-tier
// fallback). Switching is a config change: AI_PROVIDER, AI_FALLBACK_PROVIDER.
//
//   const llm = require('../ai/llm');
//   const result = await llm.generate({ feature: 'chat_reply', system, messages, tools });
//   result => { text, toolCalls, usage, model, provider, latencyMs, finishReason }
//          or { rateLimited: true, retryAfterSeconds, provider }
const { getAiConfig, resolveModel } = require('../config');
const { createOpenAiCompatibleProvider, ProviderError } = require('./openAiCompatible');
const fakeProvider = require('./fakeProvider');
const { withGenAiSpan } = require('../../observability/tracing');

class AiDisabledError extends Error {
  constructor() {
    super('AI is disabled (AI_ENABLED=false)');
    this.name = 'AiDisabledError';
  }
}

const overrides = new Map();

/** Replace a provider (tests only). Pass null to restore the default. */
function setProvider(name, provider) {
  if (provider) overrides.set(name, provider);
  else overrides.delete(name);
}

function getProvider(name, env = process.env) {
  if (overrides.has(name)) return overrides.get(name);
  if (name === 'fake') return fakeProvider;
  const config = getAiConfig(env);
  if (name === 'groq' || name === 'gemini') {
    return createOpenAiCompatibleProvider({
      name,
      baseUrl: config.baseUrls[name],
      apiKey: config.keys[name],
      timeoutMs: config.requestTimeoutMs,
    });
  }
  throw new ProviderError(`Unknown AI provider "${name}"`, { provider: name });
}

async function callProvider(name, request, env) {
  const provider = getProvider(name, env);
  const model = resolveModel(name, request, env);
  const started = Date.now();
  const result = await withGenAiSpan({ provider: name, model, feature: request.feature }, () => provider.generate({ ...request, model }));
  return { ...result, provider: name, model: result.model || model, latencyMs: Date.now() - started };
}

/**
 * Generate one model turn. `request.provider` forces a provider (e.g. 'fake'
 * in tests); otherwise AI_PROVIDER is used. AI_FALLBACK_PROVIDER is tried once
 * when the primary is rate-limited or fails with a retryable error, but only
 * if the caller passes `allowFallback: true`. Live customer chats should not:
 * Gemini's free tier may use prompts to improve Google's products.
 */
async function generate(request = {}, env = process.env) {
  const config = getAiConfig(env);
  const primary = request.provider || config.provider;
  if (primary !== 'fake' && !config.enabled) throw new AiDisabledError();

  let result;
  try {
    result = await callProvider(primary, request, env);
  } catch (error) {
    const canFallBack = request.allowFallback === true && !request.provider && config.fallbackProvider && config.fallbackProvider !== primary
      && (error.retryable || error.name === 'TimeoutError' || error.name === 'AbortError');
    if (!canFallBack) throw error;
    return callProvider(config.fallbackProvider, request, env);
  }
  // Main model's daily free budget used up: try the same provider's backup model, which has its own budget.
  // Same provider, same data terms, so this is allowed for customer chats too.
  if (result.rateLimited && result.dailyLimit && !request.model && primary === config.provider) {
    for (const model of config.backupModels.filter((entry) => entry !== result.model)) {
      const backup = await callProvider(primary, { ...request, model }, env);
      if (!backup.rateLimited) return backup;
      result = backup;
      if (!backup.dailyLimit) break; // a per-minute limit: waiting helps more than another model
    }
  }
  if (result.rateLimited && request.allowFallback === true && !request.provider && config.fallbackProvider && config.fallbackProvider !== primary) {
    return callProvider(config.fallbackProvider, request, env);
  }
  return result;
}

module.exports = { generate, getProvider, setProvider, fakeProvider, AiDisabledError, ProviderError };
