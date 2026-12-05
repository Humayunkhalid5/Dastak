# Model strategy: do we need to train a model?

**Short answer: no, not for the chat agent.** You need a hosted LLM, good instructions, tools that read live data, and retrieval over each company's knowledge. Training (or fine-tuning) becomes useful later for narrow prediction problems where Dastak has its own data: ETA, demand, dispatch ranking, fraud.

## 1. The options compared

| Approach | What it means | Cost / effort | Fits Dastak chat? |
|---|---|---|---|
| Train an LLM from scratch | Build a language model on billions of tokens | Millions of dollars, ML team, months | **No.** Never needed for this product |
| Fine-tune an LLM | Further train an existing model on your examples | Needs thousands of high-quality labelled conversations you don't have yet; must be redone per model version; facts baked in go stale | **Not now.** Doesn't fix the real need (fresh, per-company facts) |
| Prompting + tools | Instructions + functions that fetch live prices, stock, bookings | Low; immediate | **Yes**, the foundation |
| RAG | Retrieve each company's FAQs/policies/descriptions at answer time | Moderate; ingestion pipeline + vector index | **Yes**, for unstructured knowledge |
| Classic ML (trained on your data) | Gradient boosting / time series on bookings, tracking, reviews | Low–moderate once you have data | **Later**, for forecasting/ranking, not chat |

Why RAG + tools beats fine-tuning for a multi-tenant marketplace:
1. **Thousands of tenants, each with different facts.** You can't fine-tune a model per company, and one shared fine-tune would mix companies' facts (a leak risk).
2. **Facts change hourly** (prices, stock, booking status). Retrieval/tools are always current; a fine-tuned model is frozen.
3. **Traceability.** With tools and retrieval you can show *which* record the answer came from and verify numbers.
4. **Model upgrades are free.** When a better model ships, change one env var and re-run evals.

## 2. How the assistant gets "smarter" without training

1. Better knowledge: FAQ editor, policy fields, uploads, knowledge-gap loop, corrections saved as FAQs.
2. Better tools: richer, cleaner tool outputs (labels, units, availability bands).
3. Better prompts: versioned, evaluated, per-category guidance (restaurant vs plumber vs clinic).
4. Few-shot examples: a handful of ideal exchanges per business category inside the system prompt (cached).
5. Evals: every change measured on the eval set (see `OBSERVABILITY_EVALS_COST.md`).

## 3. When fine-tuning or training *does* make sense (Phase 6+)

| Problem | Data you need | Model type | Replaces |
|---|---|---|---|
| ETA prediction | `Booking.tracking` histories, distances, time of day, city | Gradient boosting (LightGBM/XGBoost) | `etaMinutes = distanceKm * 3.5 + 5` in `dispatchEngine.js` |
| Dispatch ranking | Past assignments + outcomes (on-time, rating, completion time) | Learning-to-rank | Hand-set weights in `scoreTechnician` |
| Demand forecasting | Bookings per company × service × day | Time series (Prophet / gradient boosting with calendar + Ramadan/Eid features) | Nothing (new feature) |
| No-show / cancellation risk | Booking features + outcomes | Classifier | Nothing |
| Fraud / fake reviews / fake companies | Review patterns, account signals, admin decisions | Anomaly detection + classifier | Manual admin checks |
| Intent / routing classifier (optional) | Thousands of labelled chat messages | Small fine-tuned classifier, or embeddings + logistic regression | LLM routing call (only to save cost at large scale) |

Rule of thumb: start each with a heuristic, collect labelled outcomes for 3–6 months, then train, and ship only if it beats the heuristic offline **and** in an A/B test. Always keep the heuristic as a fallback.

## 4. Choosing the LLM

- Default: **Claude Opus 5.5 (`claude-opus-5-5`)** through the official Node SDK, with `output_config.effort: 'low'` for customer chat replies and higher effort for Copilot analysis where it measurably helps.
- Cheaper tiers exist (`claude-sonnet-5-5`, `claude-haiku-5-5`). Moving a feature to one of them is a cost decision for you to make after the eval shows quality holds; the provider interface makes it a config change (`AI_CHAT_MODEL`).
- Use the server-side refusal fallback option so a declined request is retried on a fallback model; if it still fails, hand off to a human.
- Use prompt caching (stable system prompt + tools + company profile).
- Keep a second provider adapter possible (the `llm/` interface) for resilience, but don't run two in production until you need to.
- Check current model names and prices in the provider's docs before implementing; they change every few months.

## 5. Embeddings

- Anthropic doesn't offer an embeddings model; use **Voyage AI** (owned by MongoDB, recommended by Anthropic), preferably a multilingual model because customers write English, Urdu script and Roman Urdu.
- Easiest path: **MongoDB Atlas automated embedding** in Vector Search (Atlas generates and updates Voyage embeddings for a text field). Alternative: call the embedding API yourself and store vectors.
- Test Roman Urdu retrieval specifically ("AC thanda nahi kar raha" should find "AC service / gas refill"). If weak, add keyword search (hybrid) and a synonym list per category.

## 6. Speech and images (later)

- Voice notes are common in Pakistan: transcribe with a speech-to-text API that supports Urdu, then reuse the same agent.
- Photos ("is this part available?", "my AC is leaking like this"): current Claude models accept images; useful for triage in Phase 6, behind its own guardrails.
