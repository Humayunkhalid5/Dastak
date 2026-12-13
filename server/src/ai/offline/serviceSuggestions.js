// "Suggested" catalogue items for one company, ranked for that company
// instead of the same fixed list for every business of a category.
//
// Candidates: the category's starter items, plus items that similar
// businesses (same category, same city first) already sell on Dastak, plus
// model ideas when an LLM is configured. Each is scored by how well it fits
// this company's own description, existing catalogue and knowledge base
// (token overlap NLP + embeddings similarity), and by how many peers offer it.
const Service = require('../../models/Service');
const Company = require('../../models/Company');
const { categoryOf } = require('../../config/companyWorkspace');
const IDEAS = require('../../config/serviceIdeas');
const { normalizeText } = require('../rag/embeddings');
const logger = require('../../utils/logger');

const starterRow = ([name, category, price, durationMinutes, kind, unit, description]) => ({ name, category, price, durationMinutes, kind, unit, description });
const STOP = new Set('and the for with of in on to a an by our your per item visit job service services product products from at is are best'.split(' '));
const tokens = (text) => new Set(normalizeText(text).split(' ').filter((word) => word.length >= 3 && !STOP.has(word)));
const cache = new Map(); // companyId -> { at, rows } (model ideas only; 10 min)

function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  a.forEach((word) => { if (b.has(word)) shared += 1; });
  return shared / Math.sqrt(a.size * b.size);
}

async function peerItems(company, limit = 30) {
  const peers = await Company.find({ _id: { $ne: company._id }, businessCategory: company.businessCategory, approvalStatus: 'approved' }).select('_id city').limit(400).lean();
  if (!peers.length) return [];
  const sameCity = new Set(peers.filter((peer) => peer.city && peer.city === company.city).map((peer) => String(peer._id)));
  const rows = await Service.aggregate([
    { $match: { company: { $in: peers.map((peer) => peer._id) }, status: 'Active' } },
    { $group: {
      _id: { $toLower: '$name' }, name: { $first: '$name' }, category: { $first: '$category' }, kind: { $first: '$kind' }, unit: { $first: '$unit' },
      durationMinutes: { $first: '$durationMinutes' }, description: { $first: '$description' }, prices: { $push: '$price' }, companies: { $addToSet: '$company' },
    } },
    { $limit: 2000 },
  ]);
  return rows.map((row) => {
    const prices = row.prices.filter((price) => Number(price) > 0).sort((a, b) => a - b);
    const median = prices.length ? prices[Math.floor(prices.length / 2)] : 0;
    const local = row.companies.filter((id) => sameCity.has(String(id))).length;
    return {
      name: row.name, category: row.category, kind: row.kind || 'service', unit: row.unit || '', durationMinutes: row.durationMinutes || 60,
      description: row.description || '', price: Math.round(median), peers: row.companies.length, localPeers: local, source: 'peers',
    };
  }).sort((a, b) => (b.localPeers * 2 + b.peers) - (a.localPeers * 2 + a.peers)).slice(0, limit);
}

async function modelIdeas(company, existing, peers) {
  const { llmUsable } = require('../chatAgent/orchestrator');
  if (!llmUsable(company)) return [];
  const key = String(company._id);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.rows;
  const llm = require('../llm');
  const { profileText } = require('../rag/indexer');
  try {
    const result = await llm.generate({
      feature: 'service_suggestions', maxTokens: 700, temperature: 0.4, allowFallback: true,
      system: 'You suggest new catalogue items for a small business on Dastak (Pakistan). Reply with JSON only: {"items":[{"name":"","category":"","kind":"service|product","price":0,"unit":"","durationMinutes":60,"description":"","why":""}]}. 5 items the business does NOT already offer, that fit what it does, its city and how it serves customers. Prices in PKR, realistic for Pakistan; use the peer prices given when the item matches one. description: one plain sentence. why: under 12 words.',
      messages: [{ role: 'user', content: `${profileText(company)}\n\nAlready offers: ${existing.map((row) => row.name).join(', ') || 'nothing yet'}\n\nSimilar businesses sell (name, median PKR): ${peers.slice(0, 15).map((row) => `${row.name} ${row.price}`).join('; ') || 'no data'}` }],
    });
    const json = String(result.text || '').match(/\{[\s\S]*\}/)?.[0];
    const items = json ? JSON.parse(json).items || [] : [];
    const rows = items.slice(0, 6).filter((row) => row?.name).map((row) => ({
      name: String(row.name).slice(0, 120), category: String(row.category || 'General').slice(0, 80), kind: row.kind === 'product' ? 'product' : 'service',
      price: Math.max(0, Math.round(Number(row.price) || 0)), unit: String(row.unit || '').slice(0, 40), durationMinutes: Math.min(Math.max(Number(row.durationMinutes) || 60, 15), 10080),
      description: String(row.description || '').slice(0, 400), why: String(row.why || '').slice(0, 120), source: 'ai',
    }));
    cache.set(key, { at: Date.now(), rows });
    return rows;
  } catch (error) {
    logger.warn({ err: error.message }, 'service suggestions: model ideas failed');
    return [];
  }
}

/** Ranked suggestions: [{ name, category, price, durationMinutes, kind, unit, description, source, why, added }]. */
async function suggestionsFor(company, { withModel = true } = {}) {
  const category = categoryOf(company.businessCategory);
  const existing = await Service.find({ company: company._id }).select('name category description').lean();
  const have = new Set(existing.map((row) => row.name.toLowerCase()));
  const profile = tokens([company.description, (company.areas || []).join(' '), ...existing.map((row) => `${row.name} ${row.category} ${row.description || ''}`)].join(' '));
  const peers = await peerItems(company).catch(() => []);
  const ideas = withModel ? await modelIdeas(company, existing, peers) : [];

  const byName = new Map();
  const add = (row) => {
    const key = row.name.toLowerCase();
    const prev = byName.get(key);
    if (prev) { prev.peers = Math.max(prev.peers || 0, row.peers || 0); prev.localPeers = Math.max(prev.localPeers || 0, row.localPeers || 0); if (!prev.price && row.price) prev.price = row.price; return; }
    byName.set(key, { ...row });
  };
  ideas.forEach(add);
  category.starter.map(starterRow).forEach((row) => add({ ...row, source: 'starter' }));
  (IDEAS[category.value] || []).map(starterRow).forEach((row) => add({ ...row, source: 'idea' }));
  peers.forEach(add);

  const scored = [...byName.values()].map((row) => {
    const fit = overlap(tokens(`${row.name} ${row.category} ${row.description}`), profile);
    const popularity = Math.min(1, ((row.localPeers || 0) * 2 + (row.peers || 0)) / 10);
    const base = row.source === 'ai' ? 0.6 : row.source === 'starter' ? 0.3 : row.source === 'idea' ? 0.15 : 0;
    const score = base + fit + popularity;
    const why = row.why
      || (row.localPeers ? `${row.localPeers} similar business${row.localPeers > 1 ? 'es' : ''} in ${company.city} offer this`
        : row.peers ? `Offered by ${row.peers} similar business${row.peers > 1 ? 'es' : ''} on Dastak`
          : fit > 0.15 ? 'Fits what you already offer' : `Common for ${category.label.toLowerCase()} businesses`);
    return { ...row, score, why, added: have.has(row.name.toLowerCase()) };
  });
  return {
    category: category.label,
    templates: scored.sort((a, b) => Number(a.added) - Number(b.added) || b.score - a.score).slice(0, 18)
      .map(({ score, peers: _p, localPeers: _l, ...row }) => row),
  };
}

module.exports = { suggestionsFor };
