// Hybrid retrieval: vector similarity + keyword match, merged with
// reciprocal rank fusion. Always filtered to one company (plus Dastak's own
// platform help), so one business's knowledge never reaches another's chat.
//
// With ATLAS_VECTOR_INDEX set (MongoDB Atlas, free M0 works) the vector part
// uses $vectorSearch; otherwise similarity is computed in memory, which is
// fine for a pilot-sized knowledge base.
const AiKnowledgeChunk = require('../../models/AiKnowledgeChunk');
const { embed, cosine, normalizeText, HASH_MODEL } = require('./embeddings');

const RRF_K = 60;
const MAX_CANDIDATES = 3000;

function scopeFilter(companyId) {
  return { $or: [{ company: companyId }, { company: null, scope: 'platform' }] };
}

async function vectorCandidates(companyId, queryVector, model, limit) {
  if (process.env.ATLAS_VECTOR_INDEX) {
    try {
      return await AiKnowledgeChunk.aggregate([
        { $vectorSearch: { index: process.env.ATLAS_VECTOR_INDEX, path: 'embedding', queryVector, numCandidates: limit * 20, limit: limit * 3, filter: { company: companyId, embeddingModel: model } } },
        { $project: { text: 1, sourceTitle: 1, sourceType: 1, sourceId: 1, score: { $meta: 'vectorSearchScore' } } },
      ]);
    } catch {
      // Index missing or not on Atlas: fall through to in-memory search.
    }
  }
  const chunks = await AiKnowledgeChunk.find({ ...scopeFilter(companyId), embeddingModel: model }).select('+embedding text sourceTitle sourceType sourceId').limit(MAX_CANDIDATES).lean();
  return chunks
    .map((chunk) => ({ ...chunk, score: cosine(queryVector, chunk.embedding), embedding: undefined }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit * 3);
}

async function keywordCandidates(companyId, query, limit) {
  const words = normalizeText(query).split(' ').filter((word) => word.length >= 3);
  if (!words.length) return [];
  try {
    return await AiKnowledgeChunk.find({ ...scopeFilter(companyId), $text: { $search: words.join(' ') } }, { score: { $meta: 'textScore' } })
      .select('text sourceTitle sourceType sourceId').sort({ score: { $meta: 'textScore' } }).limit(limit * 3).lean();
  } catch {
    return [];
  }
}

/**
 * Top chunks for a question: [{ text, sourceTitle, sourceType, sourceId, score }].
 * minScore drops weak vector-only matches (keyword matches always count).
 */
async function retrieve({ companyId, query, limit = 4 }) {
  if (!companyId || !String(query || '').trim()) return [];
  const { model, vectors } = await embed([query], { kind: 'query' });
  const [vector, keyword] = await Promise.all([vectorCandidates(companyId, vectors[0], model, limit), keywordCandidates(companyId, query, limit)]);
  const minScore = model === HASH_MODEL ? 0.25 : 0.78;
  const merged = new Map();
  vector.forEach((chunk, rank) => {
    if (chunk.score < minScore) return;
    const key = String(chunk._id);
    merged.set(key, { chunk, rrf: 1 / (RRF_K + rank + 1), vectorScore: chunk.score });
  });
  keyword.forEach((chunk, rank) => {
    const key = String(chunk._id);
    const entry = merged.get(key) || { chunk, rrf: 0 };
    entry.rrf += 1 / (RRF_K + rank + 1);
    entry.keyword = true;
    merged.set(key, entry);
  });
  return [...merged.values()]
    .sort((a, b) => b.rrf - a.rrf)
    .slice(0, limit)
    .map(({ chunk, rrf, vectorScore }) => ({ _id: chunk._id, text: chunk.text, sourceTitle: chunk.sourceTitle, sourceType: chunk.sourceType, sourceId: chunk.sourceId, score: Number(rrf.toFixed(5)), vectorScore }));
}

module.exports = { retrieve };
