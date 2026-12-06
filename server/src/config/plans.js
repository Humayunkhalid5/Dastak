// Dastak plans (Phase 5.3). Limits are enforced in code; prices are only
// shown and invoiced. Change the numbers here (or with PLAN_OVERRIDES as JSON,
// e.g. PLAN_OVERRIDES={"pro":{"pricePKR":2500}}) before publishing pricing.
//
// aiReplies      AI answers to customers per calendar month
// knowledgeItems FAQs, policies, notes and files in the AI knowledge base
// staffSeats     sign-ins for the company team (owner included)
const BASE_PLANS = {
  free: { label: 'Free', pricePKR: 0, aiReplies: null, knowledgeItems: 100, staffSeats: 2, copilot: true, whatsapp: false, digestEmail: false },
  pro: { label: 'Pro', pricePKR: 2999, aiReplies: 3000, knowledgeItems: 300, staffSeats: 5, copilot: true, whatsapp: true, digestEmail: true },
  business: { label: 'Business', pricePKR: 9999, aiReplies: 15000, knowledgeItems: 1000, staffSeats: 20, copilot: true, whatsapp: true, digestEmail: true },
};
const TIERS = Object.keys(BASE_PLANS);

function plans(env = process.env) {
  let overrides = {};
  try { overrides = env.PLAN_OVERRIDES ? JSON.parse(env.PLAN_OVERRIDES) : {}; } catch { overrides = {}; }
  const freeReplies = Number.parseInt(env.AI_DEFAULT_MONTHLY_MESSAGE_QUOTA, 10);
  return Object.fromEntries(TIERS.map((tier) => {
    const plan = { ...BASE_PLANS[tier], ...(overrides[tier] || {}), tier };
    if (plan.aiReplies === null) plan.aiReplies = Number.isFinite(freeReplies) ? freeReplies : 500;
    return [tier, plan];
  }));
}

/** The effective plan of a company, with its per-company overrides applied. */
function planFor(company, env = process.env) {
  const all = plans(env);
  const tier = TIERS.includes(company?.plan?.tier) ? company.plan.tier : 'free';
  const plan = { ...all[tier] };
  if (Number.isFinite(company?.plan?.aiReplyLimit) && company.plan.aiReplyLimit >= 0) plan.aiReplies = company.plan.aiReplyLimit;
  return plan;
}

module.exports = { TIERS, plans, planFor };
