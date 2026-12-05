# Phase 0: Platform foundations

**Goal:** make Dastak able to run background AI work and real-time events in production, without adding any AI behaviour yet.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 0.1 | Choose a long-running host for the API (Render / Railway / Fly.io / AWS) and deploy `server/src/server.js` there; keep client/admin on Vercel with `VITE_API_URL` pointing at it | `server/` Dockerfile (new), `client/vercel.json`, docs | WebSocket connects in production; `/api/health` OK |
| 0.2 | Add Redis (local Docker + managed in prod); `REDIS_URL` in env examples | `server/src/config/redis.js` (new), `.env.example` | Health endpoint reports redis status |
| 0.3 | Socket.IO Redis adapter so multiple API instances share rooms | `server/src/socket.js` | Two local instances deliver `chat:message` across each other |
| 0.4 | BullMQ setup: `queues/index.js`, a `workers/aiWorker.js` entry, graceful shutdown; extend `scripts/dev.js` to start the worker | `server/src/queues/`, `server/src/workers/`, `scripts/dev.js` | A test job enqueued from API is processed by worker |
| 0.5 | AI module skeleton: `ai/config.js` (env, `AI_ENABLED` kill switch), `ai/llm/index.js` interface, `fakeProvider.js`, `anthropicProvider.js` (unused yet) | `server/src/ai/` | Unit test calls fake provider through the interface |
| 0.6 | `AiUsage` model + `usage/ledger.js` with price table | `server/src/models/AiUsage.js` | Unit test computes cost from token counts |
| 0.7 | Structured logging with `pino` (include `requestId`), Sentry init behind env var | `server/src/app.js`, `server/src/utils/logger.js` | Logs are JSON with request id |
| 0.8 | Replace in-memory rate limiter with Redis-backed limiter (keep current limits) | `server/src/app.js` | Limits survive restart and work across instances |
| 0.9 | GitHub Actions: install, lint client, `npm test`, build | `.github/workflows/ci.yml` | CI green on PR |
| 0.10 | Object storage helper + migrate new uploads (logos/avatars/licence) to it; keep reading old base64 | `server/src/utils/uploads.js`, storage helper | New uploads stored as URLs |

## Acceptance

- `npm run dev` starts API, worker, client, admin; Redis required only when `AI_ENABLED=true` or `REDIS_URL` set (keep a no-Redis dev path working for the rest of the app).
- Existing tests pass; new tests for ledger cost and fake provider.
- Production chat updates arrive live (they don't on Vercel today).
