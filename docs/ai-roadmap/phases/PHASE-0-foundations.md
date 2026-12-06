# Phase 0: Platform foundations

**Goal:** make Dastak able to run background AI work and real-time events in production, without adding any AI behaviour yet.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 0.1 | Choose a free long-running host for the API (Oracle Cloud Always Free VM + Docker Compose; see TECH_STACK Part E) and deploy `server/src/server.js` there; keep client/admin on Vercel with `VITE_API_URL` pointing at it | `server/` Dockerfile (new), `client/vercel.json`, docs | WebSocket connects in production; `/api/health` OK |
| 0.2 | Add Redis (Docker locally, on the same free VM in prod); `REDIS_URL` in env examples | `server/src/config/redis.js` (new), `.env.example` | Health endpoint reports redis status |
| 0.3 | Socket.IO Redis adapter so multiple API instances share rooms | `server/src/socket.js` | Two local instances deliver `chat:message` across each other |
| 0.4 | BullMQ setup: `queues/index.js`, a `workers/aiWorker.js` entry, graceful shutdown; extend `scripts/dev.js` to start the worker | `server/src/queues/`, `server/src/workers/`, `scripts/dev.js` | A test job enqueued from API is processed by worker |
| 0.5 | AI module skeleton: `ai/config.js` (env, `AI_ENABLED` kill switch), `ai/llm/index.js` interface, `fakeProvider.js`, `groqProvider.js` (unused yet). **This is where AI integration starts: the first AI code in the repo** | `server/src/ai/` | Unit test calls fake provider through the interface |
| 0.6 | `AiUsage` model + `usage/ledger.js` with a price table (free tiers cost 0, but record tokens and the equivalent paid price) | `server/src/models/AiUsage.js` | Unit test computes cost from token counts |
| 0.7 | Structured logging with `pino` (include `requestId`), Sentry (free plan) or GlitchTip init behind env var | `server/src/app.js`, `server/src/utils/logger.js` | Logs are JSON with request id |
| 0.8 | Replace in-memory rate limiter with Redis-backed limiter (keep current limits) | `server/src/middleware/rateLimit.js` | Limits survive restart and work across instances |
| 0.9 | GitHub Actions: install, lint client, `npm test`, build | `.github/workflows/ci.yml` | CI green on PR |
| 0.10 | Object storage helper + migrate new uploads (logos/avatars/licence) to it; keep reading old base64 | `server/src/utils/uploads.js`, storage helper | New uploads stored as URLs |

## Status (2026-12-06): built, not yet deployed

| # | State | Where |
|---|---|---|
| 0.1 | Ready to deploy, not deployed | `server/Dockerfile`, `docker-compose.yml`, `deploy/Caddyfile`, [docs/DEPLOY_FREE.md](../../DEPLOY_FREE.md) |
| 0.2 | Done (optional; `/api/health` shows `redis`) | `server/src/config/redis.js` |
| 0.3 | Done when `REDIS_URL` is set; two-instance test needs Redis | `server/src/socket.js` |
| 0.4 | Done: BullMQ with Redis, in-memory driver without it; `npm run worker`, `npm run queue:ping`; `scripts/dev.js` starts the worker when `REDIS_URL` is set | `server/src/queues/`, `server/src/workers/` |
| 0.5 | Done: kill switch, provider interface, `fake`, `groq`, `gemini` (one OpenAI-compatible client, no vendor SDK) | `server/src/ai/` |
| 0.6 | Done | `server/src/models/AiUsage.js`, `server/src/ai/usage/ledger.js` |
| 0.7 | Done: pino + pino-http with `requestId`; Sentry/GlitchTip when `SENTRY_DSN` is set | `server/src/utils/logger.js`, `server/src/utils/sentry.js` |
| 0.8 | Done: rate-limiter-flexible, Redis store with in-memory insurance | `server/src/middleware/rateLimit.js` |
| 0.9 | Done: server tests (with Mongo + Redis services, BullMQ round trip), client lint, client + admin build | `.github/workflows/ci.yml` |
| 0.10 | Done: `STORAGE_DRIVER` inline (default) / local / s3 (R2) for logos, covers, staff pictures; licences stay inline (private) | `server/src/utils/storage.js` |

Tests: `server/test/aiFoundations.test.js`, `server/test/aiLiveWiring.test.js`.

Re-verified 2026-12-07: the real Groq/Gemini client was run over HTTP against a local stand-in that speaks their API (key header, model, tool calls, usage ledger, 429 handling, Gemini fallback only for staff tools, kill switch, and a full night-time chat turn). Real provider calls still need `GROQ_API_KEY` and `AI_ENABLED=true`, then `npm --prefix server run eval:chat:live`.

Still open: deploy to the free VM (needs the owner's Oracle, Atlas and domain accounts) and a local Redis run (needs Docker Desktop).

## Acceptance

- `npm run dev` starts API, worker, client, admin; Redis required only when `AI_ENABLED=true` or `REDIS_URL` set (keep a no-Redis dev path working for the rest of the app).
- Existing tests pass; new tests for ledger cost and fake provider.
- Production chat updates arrive live (they don't on Vercel today).

## Free stack for this phase

- Host: Oracle Cloud Always Free VM with Docker Compose (API, worker, Redis, Jaeger); client and admin stay on Vercel / Cloudflare Pages. Not Render/Koyeb free (they sleep or have no workers).
- Redis: Docker locally, same VM in prod. Errors: Sentry free or GlitchTip. CI: GitHub Actions. Storage: Cloudflare R2 free tier or VM disk.
- The provider interface must support `fake` (tests), `groq` and `gemini` (no Ollama or other self-hosted models); see [TECH_STACK.md](../TECH_STACK.md).
