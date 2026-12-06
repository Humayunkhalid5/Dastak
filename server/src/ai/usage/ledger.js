// Token metering and cost.
//
// Prices are USD per 1 million tokens. `paid` is the provider's paid-tier list
// price, used only to report what usage *would* cost; `actual` is what we pay
// (0 on free tiers). The table ships empty for paid prices on purpose: fill it
// from the provider's pricing page, or set AI_PRICE_TABLE as JSON, e.g.
//   AI_PRICE_TABLE={"openai/gpt-oss-120b":{"paid":{"input":0.15,"output":0.6}}}
const AiUsage = require('../../models/AiUsage');
const logger = require('../../utils/logger');

const DEFAULT_PRICE_TABLE = {
  'fake-1': { actual: { input: 0, output: 0 }, paid: { input: 0, output: 0 } },
};

function loadPriceTable(env = process.env) {
  if (!env.AI_PRICE_TABLE) return DEFAULT_PRICE_TABLE;
  try {
    return { ...DEFAULT_PRICE_TABLE, ...JSON.parse(env.AI_PRICE_TABLE) };
  } catch {
    logger.warn('AI_PRICE_TABLE is not valid JSON; using defaults');
    return DEFAULT_PRICE_TABLE;
  }
}

const round = (value) => Math.round(value * 1e6) / 1e6;

function priceOf(rate, inputTokens, outputTokens) {
  if (!rate) return 0;
  return round(((inputTokens || 0) * (rate.input || 0) + (outputTokens || 0) * (rate.output || 0)) / 1_000_000);
}

/** { costUsd, equivalentCostUsd } for a call. Unknown models cost 0 (free tier). */
function computeCost({ model, inputTokens = 0, outputTokens = 0 }, table = loadPriceTable()) {
  const entry = table[model] || {};
  return {
    costUsd: priceOf(entry.actual, inputTokens, outputTokens),
    equivalentCostUsd: priceOf(entry.paid, inputTokens, outputTokens),
  };
}

/**
 * Save one AiUsage row from an llm.generate() result. Never throws into the
 * caller: metering must not break a reply.
 */
async function recordUsage(result, { feature, company, booking, user, jobId, requestId, promptVersion, status } = {}) {
  try {
    const inputTokens = result?.usage?.inputTokens || 0;
    const outputTokens = result?.usage?.outputTokens || 0;
    const cost = computeCost({ model: result?.model, inputTokens, outputTokens });
    return await AiUsage.create({
      feature: feature || 'unknown',
      provider: result?.provider || 'unknown',
      model: result?.model || 'unknown',
      inputTokens,
      outputTokens,
      ...cost,
      latencyMs: result?.latencyMs || 0,
      status: status || (result?.rateLimited ? 'rate_limited' : 'ok'),
      company,
      booking,
      user,
      jobId,
      requestId,
      promptVersion,
    });
  } catch (error) {
    logger.error({ err: error.message, feature }, 'failed to record AI usage');
    return null;
  }
}

module.exports = { DEFAULT_PRICE_TABLE, loadPriceTable, computeCost, recordUsage };
