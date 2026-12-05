# Phase 3: Knowledge base (RAG)

**Goal:** the assistant answers from each company's own FAQs, policies, documents and service descriptions, with citations, and tells owners what it couldn't answer.

## Tasks

| # | Task | Files | Done when |
|---|---|---|---|
| 3.1 | Models `AiKnowledgeItem`, `AiKnowledgeChunk`, `AiKnowledgeGap` | `server/src/models/` | Schema tests |
| 3.2 | Embeddings interface + Voyage provider (or Atlas automated embedding config) | `server/src/ai/embeddings/` | Smoke script embeds sample text |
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

## Acceptance

1. Owner adds "Delivery is free above PKR 3,000" policy → customer asks "free delivery?" → correct answer citing "Delivery policy".
2. Deleting the policy removes it from answers within a minute.
3. Retrieval hit@5 ≥ 85% on the RAG eval set; 0 cross-tenant results.
4. Unanswerable question → "not sure" + handoff + logged as a gap.
