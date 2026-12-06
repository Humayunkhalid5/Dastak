// Text embeddings for the knowledge base. Free and private: the model runs
// on the server's CPU, nothing is sent to an outside service.
//
// EMBEDDING_PROVIDER
//   local (default)  multilingual-e5-small through Transformers.js (English,
//                    Urdu and Roman Urdu). The model (~120 MB) downloads once
//                    into EMBEDDING_CACHE_DIR (default server/.cache/models).
//   hash             tiny built-in hashed character-trigram vectors. No
//                    download; used in tests and as a fallback when the model
//                    can't load. Retrieval quality is lower.
const crypto = require('crypto');
const path = require('path');
const logger = require('../../utils/logger');

const HASH_MODEL = 'hash-trigram-256';
const HASH_DIMS = 256;
let localPipeline = null;
let localFailed = false;

function providerName(env = process.env) {
  return String(env.EMBEDDING_PROVIDER || 'local').trim().toLowerCase() === 'hash' ? 'hash' : 'local';
}

function localModel(env = process.env) {
  return env.EMBEDDING_MODEL || 'Xenova/multilingual-e5-small';
}

function normalizeText(text) {
  return String(text || '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

function hashEmbed(text) {
  const vector = new Array(HASH_DIMS).fill(0);
  const words = normalizeText(text).split(' ').filter(Boolean);
  for (const word of words) {
    const padded = ` ${word} `;
    const grams = padded.length <= 3 ? [padded] : Array.from({ length: padded.length - 2 }, (_, index) => padded.slice(index, index + 3));
    for (const gram of grams) {
      const digest = crypto.createHash('md5').update(gram).digest();
      vector[digest.readUInt16LE(0) % HASH_DIMS] += digest[2] & 1 ? 1 : -1;
    }
  }
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map((value) => value / norm);
}

async function loadLocal(env = process.env) {
  if (localPipeline || localFailed) return localPipeline;
  try {
    const transformers = await import('@huggingface/transformers');
    transformers.env.cacheDir = env.EMBEDDING_CACHE_DIR || path.join(__dirname, '..', '..', '..', '.cache', 'models');
    localPipeline = await transformers.pipeline('feature-extraction', localModel(env), { dtype: 'q8' });
    logger.info({ model: localModel(env) }, 'local embedding model loaded');
  } catch (error) {
    localFailed = true;
    logger.warn({ err: error.message }, 'local embedding model unavailable; falling back to hash embeddings');
  }
  return localPipeline;
}

/**
 * Embed texts. kind = 'query' | 'passage' (e5 models need the prefix).
 * Returns { model, vectors }.
 */
async function embed(texts, { kind = 'passage', env = process.env } = {}) {
  const list = (Array.isArray(texts) ? texts : [texts]).map((text) => String(text || '').slice(0, 2000));
  if (providerName(env) === 'local') {
    const pipe = await loadLocal(env);
    if (pipe) {
      const output = await pipe(list.map((text) => `${kind}: ${text}`), { pooling: 'mean', normalize: true });
      return { model: localModel(env), vectors: output.tolist() };
    }
  }
  return { model: HASH_MODEL, vectors: list.map(hashEmbed) };
}

/** The model id embed() will use now (so stored and query vectors match). */
async function activeModel(env = process.env) {
  if (providerName(env) === 'local' && await loadLocal(env)) return localModel(env);
  return HASH_MODEL;
}

function cosine(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  for (let index = 0; index < a.length; index += 1) dot += a[index] * b[index];
  return dot; // vectors are normalized
}

module.exports = { embed, activeModel, cosine, hashEmbed, normalizeText, HASH_MODEL };
