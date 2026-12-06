const { z } = require('zod');
const Service = require('../../../models/Service');
const Inventory = require('../../../models/Inventory');

const escape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Match any meaningful word of the query (≥ 2 letters), so "biryani full" finds "Chicken Biryani (full)".
function wordRegex(query) {
  const words = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2).slice(0, 8);
  return words.length ? new RegExp(words.map(escape).join('|'), 'i') : null;
}

function rank(rows, query, fields) {
  const words = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 2);
  return rows
    .map((row) => ({ row, score: words.reduce((sum, word) => sum + fields.reduce((inner, field) => inner + (String(row[field] || '').toLowerCase().includes(word) ? (field === 'name' ? 3 : 1) : 0), 0), 0) }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.row);
}

const searchCatalogue = {
  name: 'search_catalogue',
  description: 'Search this business\'s active services and products with their prices (PKR). Use for any question about what is offered or what it costs.',
  input: z.object({ query: z.string().trim().max(200).default(''), kind: z.enum(['service', 'product']).optional(), maxResults: z.number().int().min(1).max(10).default(6) }),
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'What the customer is looking for, e.g. "AC repair" or "biryani". Empty lists everything.' },
      kind: { type: 'string', enum: ['service', 'product'], description: 'Optional. Leave out unless the customer asked only for products or only for services.' },
      maxResults: { type: 'integer', minimum: 1, maximum: 10 },
    },
  },
  async handler(ctx, input) {
    const filter = { company: ctx.company._id, status: 'Active' };
    if (input.kind) filter.kind = input.kind;
    const regex = wordRegex(input.query);
    const find = (where) => Service.find(regex ? { ...where, $or: [{ name: regex }, { category: regex }, { description: regex }] } : where)
      .select('name category price unit durationMinutes description kind').limit(50).lean();
    let rows = await find(filter);
    // Models often guess the wrong kind (a restaurant's dishes are stored as services): retry without it.
    if (!rows.length && input.kind) { delete filter.kind; rows = await find(filter); }
    if (!rows.length && regex) rows = []; // nothing matched: say so instead of listing unrelated items
    const ranked = rank(rows, input.query, ['name', 'category', 'description']).slice(0, input.maxResults);
    const sharePrices = ctx.company.aiSettings?.permissions?.sharePrices !== false;
    ctx.sources.push(...ranked.map((row) => ({ type: 'service', id: String(row._id), title: row.name })));
    return {
      results: ranked.map((row) => ({
        name: row.name, kind: row.kind, category: row.category,
        ...(sharePrices ? { pricePKR: row.price, unit: row.unit || (row.kind === 'service' ? 'per job' : 'each') } : { price: 'ask the team' }),
        durationMinutes: row.kind === 'service' ? row.durationMinutes : undefined,
        description: String(row.description || '').slice(0, 300),
      })),
      note: ranked.length ? undefined : 'No matching items in the catalogue.',
    };
  },
};

function band(quantity, reorderLevel) {
  if (quantity <= 0) return 'none';
  if (quantity <= Math.max(1, reorderLevel)) return 'low';
  return 'available';
}

const checkStock = {
  name: 'check_stock',
  description: 'Check whether an item is in stock (and its selling price in PKR).',
  input: z.object({ query: z.string().trim().min(1).max(200) }),
  parameters: { type: 'object', properties: { query: { type: 'string', description: 'Item name or SKU' } }, required: ['query'] },
  enabled: (ctx) => ctx.company.aiSettings?.permissions?.shareStock !== false,
  async handler(ctx, input) {
    const regex = wordRegex(input.query);
    if (!regex) return { results: [] };
    const rows = await Inventory.find({ company: ctx.company._id, $or: [{ name: regex }, { sku: regex }, { category: regex }] })
      .select('name sku quantity reorderLevel unitPrice unit').limit(30).lean(); // unitCost is never selected
    const bands = ctx.company.aiSettings?.permissions?.stockAsBands !== false;
    const sharePrices = ctx.company.aiSettings?.permissions?.sharePrices !== false;
    const ranked = rank(rows, input.query, ['name', 'sku']).slice(0, 5);
    ctx.sources.push(...ranked.map((row) => ({ type: 'stock', id: String(row._id), title: row.name })));
    return {
      results: ranked.map((row) => ({
        name: row.name,
        inStock: row.quantity > 0,
        ...(bands ? { quantityBand: band(row.quantity, row.reorderLevel) } : { quantity: row.quantity, unit: row.unit }),
        ...(sharePrices && row.unitPrice ? { pricePKR: row.unitPrice } : {}),
      })),
      note: ranked.length ? undefined : 'No matching stock items.',
    };
  },
};

module.exports = { searchCatalogue, checkStock, wordRegex };
