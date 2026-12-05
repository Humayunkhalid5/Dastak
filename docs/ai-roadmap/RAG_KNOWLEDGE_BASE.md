# RAG knowledge base

How each company's knowledge gets into the AI assistant. RAG = retrieve the relevant facts for the question, then let the model answer from them. This is what replaces "training a model on company data".

## 1. Two kinds of knowledge

| Kind | Examples | How the agent gets it |
|---|---|---|
| **Live structured data** | prices, stock, booking status, hours, delivery fee | **Tools** that query MongoDB at answer time (`search_catalogue`, `check_stock`, `get_booking_status`). Never embedded as the source of truth, because it changes. |
| **Unstructured text** | FAQs, delivery/refund/warranty policies, service descriptions, uploaded menus/brochures, "about us" | **Vector + keyword retrieval** over chunks (`search_knowledge`) |

Service descriptions are also embedded so that "something for a leaking tap" finds "Pipe leak repair", but the price shown always comes from the live `Service` record.

## 2. Sources

| Source | Collection | Sync trigger |
|---|---|---|
| Company profile (description, areas, fulfillment, category label) | `Company` | Company update (settings/details controllers) |
| Services/products (name, category, description, unit) | `Service` | Create/update/delete service |
| FAQs (Q/A pairs written by the company) | `AiKnowledgeItem` (type `faq`) | Save in AI settings |
| Policies (delivery, cancellation, warranty, payment, custom) | `AiKnowledgeItem` (type `policy`) | Save in AI settings |
| Uploaded files (PDF, DOCX, TXT, MD; later images via OCR) | `AiKnowledgeItem` (type `file`) + object storage | Upload |
| Approved corrections from staff ("Edit answer → save to knowledge") | `AiKnowledgeItem` (type `faq`, origin `correction`) | Feedback action |
| Platform help (how Dastak booking, payment, tracking works) | `AiKnowledgeItem` with `company: null`, `scope: 'platform'` | Admin-managed |

Not sources (privacy): other customers' chats, reviews text with names, staff phone numbers, internal costs. Past conversations may only be mined for *suggested FAQs* that the company approves.

## 3. Ingestion pipeline

```text
source change → ingestionQueue.add({ companyId, sourceType, sourceId }, { jobId: `${sourceType}:${sourceId}` })
worker:
  1. load source (skip if deleted → delete its chunks)
  2. extract text (pdf/docx parser for files) → normalise whitespace, strip boilerplate
  3. chunk: heading/paragraph aware, ~300–500 tokens, 10–15% overlap; FAQ = 1 chunk per Q/A;
     service = 1 chunk "Name — Category — Description — unit"
  4. contentHash per chunk; skip unchanged chunks (saves embedding cost)
  5. embed (document input type) — or let Atlas automated embedding do it
  6. upsert AiKnowledgeChunk { company, sourceType, sourceId, sourceTitle, text, embedding, hash, version, lang }
  7. delete chunks of this source with an older version
  8. update AiKnowledgeItem.status = 'ready' | 'failed' (+ error) → emit ai:knowledge-updated to company room
```

Limits per plan: number of files, total MB, chunks per company. Reject files with macros/executables; scan uploads (ClamAV or provider scanning) before parsing.

## 4. Embeddings and index

- Model: a current multilingual Voyage model (English + Urdu + Roman Urdu). Use the same model for documents and queries, with the provider's document/query input types.
- Two implementation options:
  1. **Atlas automated embedding** (simplest): define the vector index on the `text` field and let Atlas generate and maintain embeddings with a Voyage model; query with text. GA on Atlas; public preview on Community edition.
  2. **Self-managed**: call the embedding API in the worker, store `embedding: [Number]` and index that path. More control, works anywhere.
- Hide the choice behind `ai/embeddings/index.js` and `ai/rag/retriever.js`.

Example index definition (self-managed vectors):

```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 1024, "similarity": "cosine" },
    { "type": "filter", "path": "company" },
    { "type": "filter", "path": "sourceType" },
    { "type": "filter", "path": "scope" }
  ]
}
```

(Set `numDimensions` to match the chosen model.)

## 5. Retrieval

```js
// retriever.search({ companyId, query, k = 6, sourceTypes })
[
  { $vectorSearch: {
      index: 'ai_knowledge_vector',
      path: 'embedding',
      queryVector,                 // or query text with automated embedding
      numCandidates: 100,
      limit: 20,
      filter: { $or: [ { company: companyId }, { scope: 'platform' } ] }   // tenant filter is mandatory
  } },
  { $project: { text: 1, sourceTitle: 1, sourceType: 1, sourceId: 1, score: { $meta: 'vectorSearchScore' } } }
]
```

Then:
1. **Hybrid**: also run a keyword search (Atlas Search `$search` or a `$text` index) and merge with reciprocal rank fusion. Keyword search matters for SKUs, product names ("PS5"), and Roman Urdu spellings.
2. **Rerank** (optional, Phase 3b): rerank top 20 → top 6 with a reranker model.
3. **Threshold**: if the best score is below a tuned threshold, return nothing; the agent should then say it doesn't know and hand off.
4. Return chunks with `sourceTitle` so the reply can cite "Based on: Delivery policy".

Unit test: a chunk of company A must never be returned for company B (seed two companies, same text).

## 6. Freshness and consistency

- Structured facts always via tools → always fresh.
- Text chunks are eventually consistent (seconds). Show "Last synced" in the settings page.
- Nightly reconciliation job: re-sync any source whose `updatedAt` > chunk `syncedAt`, delete orphan chunks.

## 7. Knowledge gaps loop

Log every `search_knowledge` call with no good result and every `request_human` with reason `unknown_answer` into `AiKnowledgeGap { company, question, count, lastAskedAt, status }`. Cluster similar questions weekly (embedding similarity) and show them in the dashboard card with "Add answer". This is how the assistant gets smarter without training.

## 8. Quality checks for RAG (see evals doc)

- Retrieval hit rate @k on a labelled question set per business category.
- Faithfulness: answer statements supported by retrieved chunks/tool results (LLM-as-judge + spot checks).
- Citation correctness.
- Cross-tenant leakage tests (must be 0).
