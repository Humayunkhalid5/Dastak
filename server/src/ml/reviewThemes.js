// 6.8 Review themes: what customers praise or complain about. Keyword rules
// in English and Roman Urdu always work; when the LLM is on, a batch call
// tags reviews the rules could not place (no model training).
const THEMES = {
  punctuality: /\b(late|on time|ontime|wait(ed|ing)?|delay(ed)?|der se|time pe|waqt|punctual|early|jaldi)\b/i,
  price: /\b(price|cost|expensive|cheap|overcharg\w*|mehnga|sasta|rate|paise|paisay|value|bill)\b/i,
  quality: /\b(quality|fixed|repair(ed)?|work(ed)?|kaam|theek|properly|again|broke|issue|problem|not working|kharab)\b/i,
  behaviour: /\b(polite|rude|friendly|behaviou?r|attitude|tameez|akhlaq|respect\w*|professional|helpful)\b/i,
  cleanliness: /\b(clean\w*|mess\w*|dirty|safai|ganda)\b/i,
  communication: /\b(call(ed)?|repl(y|ied)|respon\w*|update\w*|inform\w*|whatsapp|message\w*|bataya)\b/i,
};

function tagReview(text) {
  const value = String(text || '');
  return Object.entries(THEMES).filter(([, pattern]) => pattern.test(value)).map(([theme]) => theme);
}

/** reviews: [{ rating, comment }] → per-theme counts with positive/negative split. */
function summarise(reviews, tagged = new Map()) {
  const totals = Object.fromEntries(Object.keys(THEMES).map((theme) => [theme, { theme, mentions: 0, positive: 0, negative: 0 }]));
  reviews.forEach((review, index) => {
    const themes = tagged.get(index) || tagReview(review.comment);
    for (const theme of themes) {
      if (!totals[theme]) continue;
      totals[theme].mentions += 1;
      if (review.rating >= 4) totals[theme].positive += 1;
      else if (review.rating <= 2) totals[theme].negative += 1;
    }
  });
  return Object.values(totals).filter((row) => row.mentions > 0).sort((a, b) => b.mentions - a.mentions);
}

/** Optional LLM pass for reviews with text but no keyword match. */
async function tagWithLlm(reviews, { company } = {}) {
  const { llmUsable } = require('../ai/chatAgent/orchestrator');
  const tagged = new Map();
  const pending = reviews.map((review, index) => ({ index, text: String(review.comment || '').slice(0, 400) })).filter((row) => row.text.length > 15 && !tagReview(row.text).length).slice(0, 40);
  if (!pending.length || !llmUsable(company)) return tagged;
  try {
    const llm = require('../ai/llm');
    const response = await llm.generate({
      feature: 'review_themes', allowFallback: true, temperature: 0, maxTokens: 600,
      system: `Tag each customer review with 0-3 themes from: ${Object.keys(THEMES).join(', ')}. Reply with JSON only: {"tags": {"<id>": ["theme", ...]}}.`,
      messages: [{ role: 'user', content: JSON.stringify(pending.map((row) => ({ id: row.index, text: row.text }))) }],
    });
    if (company?._id) await require('../ai/usage/ledger').recordUsage(response, { feature: 'review_themes', company: company._id }).catch(() => {});
    if (response.rateLimited) return tagged;
    const parsed = JSON.parse(String(response.text || '').replace(/^```(json)?|```$/g, '').trim());
    for (const [id, themes] of Object.entries(parsed.tags || {})) {
      const valid = (Array.isArray(themes) ? themes : []).filter((theme) => THEMES[theme]);
      if (valid.length) tagged.set(Number(id), valid);
    }
  } catch { /* keyword tags are enough */ }
  return tagged;
}

module.exports = { THEMES, tagReview, summarise, tagWithLlm };
