// Keeps AiKnowledgeChunk in step with what a company publishes: its profile,
// active services and knowledge items. Unchanged text keeps its embedding.
const crypto = require('crypto');
const Company = require('../../models/Company');
const Service = require('../../models/Service');
const AiKnowledgeItem = require('../../models/AiKnowledgeItem');
const AiKnowledgeChunk = require('../../models/AiKnowledgeChunk');
const { getWorkspace } = require('../../config/companyWorkspace');
const { fulfillmentOf } = require('../../config/fulfillment');
const { chunkText } = require('./chunker');
const { embed, activeModel } = require('./embeddings');
const { emitTo } = require('../../realtime/emit');
const queues = require('../../queues');

const hashOf = (text) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 40);

/** Replace the chunks of one source, re-embedding only changed text. */
async function replaceSourceChunks({ companyId, scope = 'company', sourceType, sourceId, sourceTitle, pieces }) {
  const model = await activeModel();
  const filter = { company: companyId || null, sourceType, ...(sourceId ? { sourceId } : {}) };
  const existing = await AiKnowledgeChunk.find(filter).select('+embedding hash embeddingModel').lean();
  const byHash = new Map(existing.filter((chunk) => chunk.embeddingModel === model).map((chunk) => [chunk.hash, chunk]));
  const wanted = pieces.map((piece, position) => ({ ...piece, position, hash: hashOf(`${sourceTitle}\n${piece.text}`) }));
  const toEmbed = wanted.filter((piece) => !byHash.has(piece.hash));
  const vectors = toEmbed.length ? (await embed(toEmbed.map((piece) => piece.text), { kind: 'passage' })).vectors : [];
  toEmbed.forEach((piece, index) => { piece.embedding = vectors[index]; });

  const keep = new Set(wanted.map((piece) => piece.hash));
  await AiKnowledgeChunk.deleteMany({ ...filter, $or: [{ hash: { $nin: [...keep] } }, { embeddingModel: { $ne: model } }] });
  const stillThere = new Set((await AiKnowledgeChunk.find(filter).select('hash').lean()).map((chunk) => chunk.hash));
  const inserts = wanted.filter((piece) => !stillThere.has(piece.hash)).map((piece) => ({
    company: companyId || null, scope, sourceType, sourceId, sourceTitle, text: piece.text.slice(0, 4000), hash: piece.hash,
    embedding: piece.embedding || byHash.get(piece.hash)?.embedding, embeddingModel: model, position: piece.position,
  }));
  if (inserts.length) await AiKnowledgeChunk.insertMany(inserts);
  return wanted.length;
}

function profileText(company) {
  const workspace = getWorkspace(company);
  const lines = [
    `${company.name} is a ${workspace.businessCategoryLabel} business in ${company.city}${company.province ? `, ${company.province}` : ''}.`,
    company.description || '',
    company.areas?.length ? `Areas served: ${company.areas.join(', ')}.` : '',
    `How customers are served: ${(workspace.fulfillment || []).map((type) => fulfillmentOf(type).label).join(', ')}.`,
    workspace.fulfillment?.includes('delivery') ? `Delivery fee: PKR ${Number(company.deliveryFee || 0).toLocaleString('en-US')}.` : '',
  ];
  return lines.filter(Boolean).join('\n');
}

function serviceText(service) {
  return [
    `${service.name} (${service.kind === 'product' ? 'product' : 'service'}, ${service.category}).`,
    `Price: PKR ${Number(service.price).toLocaleString('en-US')}${service.unit ? ` ${service.unit}` : ''}.`,
    service.kind !== 'product' && service.durationMinutes ? `Takes about ${service.durationMinutes} minutes.` : '',
    service.description || '',
  ].filter(Boolean).join(' ');
}

function itemPieces(item) {
  if (item.type === 'faq') return [{ text: `Q: ${item.question}\nA: ${item.answer}` }];
  const body = item.type === 'file' ? item.file?.text : item.body;
  return chunkText(body || '', { title: item.title });
}

function itemTitle(item) {
  if (item.type === 'faq') return item.question.slice(0, 120);
  return item.title || item.file?.name || item.type;
}

/** (Re)index one knowledge item. */
async function ingestItem(itemId) {
  const item = await AiKnowledgeItem.findById(itemId).select('+file.text');
  if (!item) return { skipped: 'missing' };
  item.status = 'processing';
  item.error = '';
  await item.save();
  try {
    const count = await replaceSourceChunks({
      companyId: item.company, scope: item.scope, sourceType: item.scope === 'platform' ? 'platform' : item.type, sourceId: item._id, sourceTitle: itemTitle(item), pieces: itemPieces(item),
    });
    item.status = 'ready';
    item.chunkCount = count;
    item.syncedAt = new Date();
  } catch (error) {
    item.status = 'failed';
    item.error = error.message.slice(0, 300);
  }
  await item.save();
  if (item.company) emitTo(`company:${item.company}`, 'ai:knowledge-updated', { itemId: String(item._id), status: item.status, chunkCount: item.chunkCount });
  return { status: item.status, chunkCount: item.chunkCount };
}

async function removeItemChunks(item) {
  await AiKnowledgeChunk.deleteMany({ sourceId: item._id });
}

/** Re-sync the company profile and every active service. */
async function syncCompany(companyId) {
  const company = await Company.findById(companyId).lean();
  if (!company) return { skipped: 'missing' };
  await replaceSourceChunks({ companyId, sourceType: 'company', sourceId: company._id, sourceTitle: `About ${company.name}`, pieces: [{ text: profileText(company) }] });
  const services = await Service.find({ company: companyId, status: 'Active' }).lean();
  for (const service of services) {
    await replaceSourceChunks({ companyId, sourceType: 'service', sourceId: service._id, sourceTitle: service.name, pieces: [{ text: serviceText(service) }] });
  }
  const activeIds = services.map((service) => service._id);
  await AiKnowledgeChunk.deleteMany({ company: companyId, sourceType: 'service', sourceId: { $nin: activeIds } });
  emitTo(`company:${companyId}`, 'ai:knowledge-updated', { itemId: null, status: 'ready', services: services.length });
  return { services: services.length };
}

/** Debounced re-sync after catalogue or profile edits. */
function scheduleCompanySync(companyId) {
  return queues.enqueue(queues.QUEUE_NAMES.AI, 'knowledge.sync', { companyId: String(companyId) }, { jobId: `ksync:${companyId}`, delayMs: 5000 }).catch(() => null);
}

function scheduleIngest(itemId) {
  return queues.enqueue(queues.QUEUE_NAMES.AI, 'knowledge.ingest', { itemId: String(itemId) }, { jobId: `kingest:${itemId}`, delayMs: 0 }).catch(() => null);
}

module.exports = { replaceSourceChunks, ingestItem, removeItemChunks, syncCompany, scheduleCompanySync, scheduleIngest, profileText, serviceText };
