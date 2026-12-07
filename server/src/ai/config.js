// AI settings, read from the environment at call time so a restart is not
// needed in tests and the kill switch can be flipped by changing env + restart.
//
// AI_ENABLED=false (default) is the global kill switch: no request reaches a
// real model provider. The fake provider used in tests is not a model call
// and keeps working.

const PROVIDERS = ['fake', 'groq', 'gemini'];

const DEFAULT_MODELS = {
  // Check the provider's model list before relying on these; ids change often.
  groq: 'openai/gpt-oss-120b',
  gemini: 'gemini-flash-lite-latest',
  fake: 'fake-1',
};

function bool(value, fallback = false) {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function int(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const DEFAULT_BACKUP_MODELS = { groq: 'openai/gpt-oss-20b' };

/**
 * Backup models on the same provider, tried in order once the main model's daily
 * free budget is used up. Groq's limits are per model, so each extra model adds
 * its own daily budget within the same account, which Groq's terms allow
 * (extra accounts or keys to get around limits are not allowed).
 * AI_BACKUP_MODEL takes one model or a comma-separated list; "none" turns it off.
 */
function backupModels(provider, env) {
  const value = String(env.AI_BACKUP_MODEL || '').trim();
  if (value.toLowerCase() === 'none') return [];
  const list = (value || DEFAULT_BACKUP_MODELS[provider] || '').split(',').map((entry) => entry.trim()).filter(Boolean);
  return [...new Set(list)].slice(0, 5);
}

function getAiConfig(env = process.env) {
  const provider = String(env.AI_PROVIDER || 'groq').trim().toLowerCase();
  const fallbackProvider = String(env.AI_FALLBACK_PROVIDER || '').trim().toLowerCase();
  return {
    enabled: bool(env.AI_ENABLED, false),
    provider: PROVIDERS.includes(provider) ? provider : 'groq',
    fallbackProvider: PROVIDERS.includes(fallbackProvider) ? fallbackProvider : null,
    chatModel: String(env.AI_CHAT_MODEL || '').trim() || null,
    copilotModel: String(env.AI_COPILOT_MODEL || '').trim() || null,
    // Same provider, smaller model with its own free daily budget: used only when the main model's daily
    // token or request limit is used up. Set AI_BACKUP_MODEL=none to turn it off.
    backupModels: backupModels(provider, env),
    backupModel: backupModels(provider, env)[0] || null,
    requestTimeoutMs: int(env.AI_REQUEST_TIMEOUT_MS, 30_000),
    replyGraceSeconds: int(env.AI_REPLY_GRACE_SECONDS, 90),
    maxToolSteps: int(env.AI_MAX_TOOL_STEPS, 6),
    monthlyMessageQuota: int(env.AI_DEFAULT_MONTHLY_MESSAGE_QUOTA, 500),
    keys: {
      groq: String(env.GROQ_API_KEY || '').trim(),
      gemini: String(env.GEMINI_API_KEY || '').trim(),
    },
    baseUrls: {
      groq: String(env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, ''),
      gemini: String(env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai').replace(/\/$/, ''),
    },
  };
}

function isAiEnabled(env = process.env) {
  return getAiConfig(env).enabled;
}

/** Model id for a provider: explicit request > feature env > provider default. */
function resolveModel(provider, { model, feature } = {}, env = process.env) {
  if (model) return model;
  const config = getAiConfig(env);
  if (provider === config.provider) {
    if (feature === 'copilot' && config.copilotModel) return config.copilotModel;
    if (config.chatModel) return config.chatModel;
  }
  return DEFAULT_MODELS[provider] || null;
}

/** Safe summary for /api/health and the admin console: never includes keys. */
function aiStatus(env = process.env) {
  const config = getAiConfig(env);
  return {
    enabled: config.enabled,
    provider: config.provider,
    fallbackProvider: config.fallbackProvider,
    providerReady: config.provider === 'fake' || Boolean(config.keys[config.provider]),
  };
}

module.exports = { PROVIDERS, DEFAULT_MODELS, getAiConfig, isAiEnabled, resolveModel, aiStatus };
