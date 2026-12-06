# Phase 3: Knowledge base (RAG)

**Goal:** the assistant answers from each company's own FAQs, policies, documents and service descriptions, with citations, and tells owners what it couldn't answer.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 3.1 | Models `AiKnowledgeItem`, `AiKnowledgeChunk`, `AiKnowledgeGap` | `server/src/models/` | Schema tests |
| 3.2 | Embeddings interface + free local provider (`multilingual-e5-small` via Transformers.js) | `server/src/ai/embeddings/` | Smoke script embeds sample text |
| 3.3 | Atlas Vector Search index (+ text index) creation script; local dev fallback to keyword search when vector search unavailable | `server/src/scripts/createAiIndexes.js` | Index ready on Atlas; dev still works |
| 3.4 | Chunker (heading-aware, overlap, FAQ = 1 chunk, service = 1 chunk) with tests | `server/src/ai/rag/chunker.js` | Tests |
| 3.5 | Ingestion worker: extract (pdf/docx/txt), hash, embed changed chunks, upsert, delete stale; status events | `server/src/ai/rag/ingest.js`, `ingestionQueue.js` | Upload → ready in < 1 min for a 10-page PDF |
| 3.6 | Syncers: hooks in service/company controllers enqueue re-sync; nightly reconciliation job | `serviceController.js`, `companyController.js`, `rag/syncers/` | Editing a service updates its chunk |
| 3.7 | Retriever: `$vectorSearch` with mandatory company filter + keyword search + RRF merge + score threshold | `server/src/ai/rag/retriever.js` | Cross-tenant test passes; hit-rate eval |
| 3.8 | `search_knowledge` tool; sources recorded in `aiMeta.sources`; "Based on" UI line | tools, `ChatWorkspace.jsx` | Citation shown |
| 3.9 | Knowledge UI: FAQ editor, policy fields (delivery, cancellation, warranty, payment), file upload via pre-signed URL, list with status/sync time, delete | client AI settings | Owner manages knowledge without help |
| 3.10 | Test console (`POST /ai/test`): ask → answer + tools + sources | route + UI | Owner can try questions |
| 3.11 | "Edit answer → save to knowledge" from inbox | `/chats/messages/:id/correct` | Correction becomes FAQ and is used next time |
| 3.12 | Knowledge gaps: log misses, weekly clustering job, dashboard card | `AiKnowledgeGap`, dashboard | Card lists top unanswered questions |
| 3.13 | Platform help content (how booking/payment/tracking works) as `scope: 'platform'` items managed by admin | admin + seed | AI can explain Dastak itself |
| 3.14 | Eval v2: +100 RAG cases (policy, FAQ, Roman Urdu paraphrases), faithfulness judge | evals | Scores recorded |


## Status (2026-12-07): built and tested with the real model

- Retrieval eval (`npm --prefix server run eval:rag`, 36 English and Roman Urdu questions, 2 businesses): hit@5 100%, hit@1 94.4%, 0 cross-business leaks. Live acceptance 13/13 (2026-12-07).

- Server: `AiKnowledgeItem`, `AiKnowledgeChunk`, `AiKnowledgeGap`; chunker, local `multilingual-e5-small` embeddings on CPU (verified, ~120 MB one-time download into `server/.cache/models`), hash fallback, hybrid retrieval with RRF (`ai/rag/`), PDF/Word/text upload, corrections from the inbox, gaps, owner test console (`controllers/aiKnowledgeController.js`).
- Client: Knowledge, Unanswered and Test tabs on the AI assistant page; "Edit answer" on AI messages.

## Acceptance

1. Owner adds "Delivery is free above PKR 3,000" policy → customer asks "free delivery?" → correct answer citing "Delivery policy".
2. Deleting the policy removes it from answers within a minute.
3. Retrieval hit@5 ≥ 85% on the RAG eval set; 0 cross-tenant results.
4. Unanswerable question → "not sure" + handoff + logged as a gap.

## Design notes (UX for this phase)

- **Source hint** under answers that used knowledge: "Based on: Services list · Delivery policy" (collapsed by default).
- **Settings section 7, Knowledge base:** FAQ editor (Q/A pairs), policy text areas (delivery, cancellation, warranty, payment), file uploads (PDF/DOCX/TXT), and a "What your AI knows" preview listing synced sources (Profile, N services, N stock items, N FAQs, N files) with last sync time.
- **Settings section 8, Test console:** sandbox chat where the owner asks questions and sees the answer plus which sources and tools were used. No customer sees it.
- **Edit answer → save to knowledge** on each AI message in the company inbox turns a correction into an FAQ entry.
- **Knowledge gaps card** on the dashboard, weekly: "Customers asked 12 things your AI couldn't answer" → list with one-click "Add answer".

## Free stack for this phase

Embeddings with `multilingual-e5-small` via Transformers.js in the worker; vectors in MongoDB Atlas M0 `$vectorSearch`, with in-memory cosine search as the local fallback; uploads in Cloudflare R2 free tier or on the VM disk.
