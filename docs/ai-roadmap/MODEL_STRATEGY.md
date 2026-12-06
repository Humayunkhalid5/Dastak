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

- **Project rule: free tools only.** Default: an open model on the **Groq free tier** (pick the current best tool-calling model from Groq's model list) for customer chat and Copilot.
- **Gemini free tier** as a fallback for non-customer text (drafts, evals), because its free tier may use prompts to improve Google products. Tests and the PR eval suite use a scripted fake provider, so they need no model at all. Ollama and other self-hosted models are not used.
- Free tiers are rate-limited: on a 429, retry inside the grace window, then send the away message or hand off to a human.
- Keep the system prompt + tools + company profile stable so providers that cache prefixes can reuse them.
- Paid models (Claude, Gemini paid, Groq paid) are an upgrade path only: the provider interface makes it a config change (`AI_PROVIDER`, `AI_CHAT_MODEL`) once evals and the budget justify it.
- Keep a second provider adapter possible (the `llm/` interface) for resilience, but don't run two in production until you need to.
- Check current model names and prices in the provider's docs before implementing; they change every few months.

## 5. Embeddings

- Free and private: **`multilingual-e5-small`** run locally with Transformers.js in the worker. Multilingual matters because customers write English, Urdu script and Roman Urdu.
- Store vectors yourself and search with MongoDB Atlas M0 `$vectorSearch`. Paid upgrade path: Voyage or Gemini embeddings.
- Test Roman Urdu retrieval specifically ("AC thanda nahi kar raha" should find "AC service / gas refill"). If weak, add keyword search (hybrid) and a synonym list per category.

## 6. Speech and images (later)

- Voice notes are common in Pakistan: transcribe with a speech-to-text API that supports Urdu, then reuse the same agent.
- Photos ("is this part available?", "my AC is leaking like this"): current multimodal models (e.g. Gemini, some Groq-hosted models) accept images; useful for triage in Phase 6, behind its own guardrails.
