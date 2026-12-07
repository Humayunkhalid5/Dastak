// 6.9 Pricing hints (advisory only, never applied automatically). Compares
// each of the business's prices with what other approved businesses in the
// same city charge for the same category, and with its own demand trend.
// Needs at least MIN_PEERS comparable prices; otherwise it says so.
const { median, round } = require('./features');

const MIN_PEERS = 3;
const words = (text) => new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2));

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

/** Peers that share the category and at least one name word (so "AC repair" is not compared with "AC installation" when better matches exist). */
function comparable(service, peers) {
  const sameCategory = peers.filter((peer) => peer.category === service.category && (peer.kind || 'service') === (service.kind || 'service'));
  const name = words(service.name);
  const close = sameCategory.filter((peer) => [...words(peer.name)].some((word) => name.has(word)));
  return close.length >= MIN_PEERS ? close : sameCategory;
}

/**
 * services: this business's active services [{ name, category, kind, price }]
 * peers: other businesses' active services in the same city
 * demand: demandForecast() rows [{ service, trend, expectedNext7Days, lastWeek }]
 */
function pricingHints(services, peers, demand = []) {
  const trendOf = new Map(demand.map((row) => [row.service, row]));
  return services.map((service) => {
    const prices = comparable(service, peers).map((peer) => Number(peer.price)).filter((price) => price > 0).sort((a, b) => a - b);
    const trend = trendOf.get(service.name)?.trend || 'flat';
    const base = { service: service.name, category: service.category, price: service.price, peers: prices.length, trend };
    if (prices.length < MIN_PEERS) return { ...base, position: 'unknown', hint: `Not enough similar prices in your city yet (${prices.length} found).` };
    const low = round(quantile(prices, 0.25), 0);
    const mid = round(median(prices), 0);
    const high = round(quantile(prices, 0.75), 0);
    const range = { low, median: mid, high };
    const usual = low === high ? `PKR ${low}` : `PKR ${low}–${high}`;
    if (service.price > high * 1.15) {
      return { ...base, ...range, position: 'above', hint: trend === 'down'
        ? `Above most businesses (usual ${usual}) and bookings are falling. A price nearer PKR ${mid} may win more jobs.`
        : `Above most businesses (usual ${usual}). Fine if your service is premium; say why in the description.` };
    }
    if (service.price < low * 0.85) {
      return { ...base, ...range, position: 'below', hint: trend === 'up'
        ? `Below most businesses (usual ${usual}) while demand is rising. You could raise it toward PKR ${mid}.`
        : `Below most businesses (usual ${usual}). Check it still covers your costs.` };
    }
    return { ...base, ...range, position: 'in_range', hint: `In the usual range for your city (${usual}).` };
  }).sort((a, b) => ({ above: 0, below: 1, in_range: 2, unknown: 3 }[a.position] - { above: 0, below: 1, in_range: 2, unknown: 3 }[b.position]));
}

module.exports = { pricingHints, comparable, quantile, MIN_PEERS };
