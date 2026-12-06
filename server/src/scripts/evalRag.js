#!/usr/bin/env node
// Retrieval eval for the knowledge base (Phase 3 acceptance 3):
//   npm run eval:rag
// Seeds two businesses' FAQs and policies, indexes them with the configured
// embeddings (local multilingual-e5-small by default, free, on CPU), asks
// English and Roman Urdu questions, and reports:
//   hit@5        the expected source is among the top 5 results (target ≥ 85%)
//   cross-tenant results that belong to the other business (target 0)
// No model calls and no API key. Uses a throwaway database (EVAL_RAG_MONGODB_URI,
// default dastak_eval_rag). Results go to evals/rag/results/<timestamp>.json.
require('dotenv').config({ path: require('path').join(__dirname, '..', '..', '.env') });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'warn';
const root = path.join(__dirname, '..', '..', 'evals', 'rag');
const fixture = JSON.parse(fs.readFileSync(path.join(root, 'fixture.json'), 'utf8'));
const { cases } = JSON.parse(fs.readFileSync(path.join(root, 'cases.json'), 'utf8'));
const uri = process.env.EVAL_RAG_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak_eval_rag';
const TARGET = Number(process.env.EVAL_RAG_TARGET || 0.85);

async function main() {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
  await mongoose.connection.dropDatabase();
  const Company = require('../models/Company');
  const AiKnowledgeItem = require('../models/AiKnowledgeItem');
  const { ingestItem } = require('../ai/rag/indexer');
  const { retrieve } = require('../ai/rag/retriever');
  const { activeModel } = require('../ai/rag/embeddings');

  const companies = {};
  const sourceOf = {}; // item id -> { company key, item key }
  for (const [key, spec] of Object.entries(fixture.companies)) {
    const company = await Company.create({ name: spec.name, slug: `${key}-rag-eval`, email: `${key}@rag.test`, city: spec.city, approvalStatus: 'approved' });
    companies[key] = company;
    for (const { key: itemKey, ...item } of spec.items) {
      const created = await AiKnowledgeItem.create({ ...item, company: company._id });
      await ingestItem(created._id);
      sourceOf[String(created._id)] = { company: key, item: itemKey };
    }
  }

  const rows = [];
  for (const testCase of cases) {
    const hits = await retrieve({ companyId: companies[testCase.company]._id, query: testCase.q, limit: 5 });
    const found = hits.map((hit) => sourceOf[String(hit.sourceId)]).filter(Boolean);
    const rank = found.findIndex((source) => source.item === testCase.expect) + 1;
    const leaks = found.filter((source) => source.company !== testCase.company).length;
    rows.push({ ...testCase, rank, leaks, top: found.map((source) => source.item) });
    console.log(`${rank ? '✔' : '✖'} [${testCase.company}] ${testCase.q}  → ${rank ? `#${rank}` : `missed (got ${found.map((source) => source.item).join(', ') || 'nothing'})`}${leaks ? `  LEAK x${leaks}` : ''}`);
  }
  const hitRate = rows.filter((row) => row.rank > 0).length / rows.length;
  const hit1 = rows.filter((row) => row.rank === 1).length / rows.length;
  const leaks = rows.reduce((sum, row) => sum + row.leaks, 0);
  const model = await activeModel();
  console.log(`\nhit@5 ${(hitRate * 100).toFixed(1)}% (target ${TARGET * 100}%) · hit@1 ${(hit1 * 100).toFixed(1)}% · cross-tenant results ${leaks} · ${rows.length} questions · embeddings ${model}`);
  const dir = path.join(root, 'results');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}.json`), JSON.stringify({ at: new Date(), model, hitRate, hit1, leaks, rows }, null, 2));
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  process.exit(hitRate >= TARGET && leaks === 0 ? 0 : 1);
}

main().catch((error) => { console.error(error); process.exit(1); });
