// Entry point of the Dastak AI module (Phase 0 skeleton).
//
//   ai/config.js        env, AI_ENABLED kill switch, model defaults
//   ai/llm/             provider interface: fake, groq (free tier), gemini (free tier)
//   ai/usage/ledger.js  token metering and cost
//
// Later phases add ai/chatAgent (auto-reply), ai/rag (knowledge base),
// ai/guardrails and ai/evals. See docs/ai-roadmap/.
const config = require('./config');
const llm = require('./llm');
const ledger = require('./usage/ledger');

module.exports = { ...config, llm, ledger };
