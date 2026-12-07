// 6.10 Customer recommendations: "Your AC service is due", "Before summer…",
// "People who booked X also booked Y", "Popular in Lahore". Baseline is the
// popular-in-city list; the other reasons are added on top from the customer's
// own history and the season. No personal data leaves the server and nothing
// is shown about other customers except counts.
const { monthOf, round } = require('./features');

// How often a service usually comes round again, in days.
const RECURRING = [
  [/\b(ac|a\/c|air ?con|split|inverter|cooling)\b/i, 180, 'AC service'],
  [/\b(clean|cleaning|deep clean|sofa|carpet|tank)\b/i, 45, 'cleaning'],
  [/\b(pest|termite|fumigat)/i, 90, 'pest control'],
  [/\b(oil change|tuning|car service|auto service|engine oil)\b/i, 90, 'car service'],
  [/\b(salon|haircut|facial|barber|spa)\b/i, 30, 'salon visit'],
  [/\b(generator|ups|solar)\b/i, 180, 'generator/solar service'],
  [/\b(water filter|ro plant|filter change)\b/i, 120, 'filter change'],
];
const COOLING = /\b(ac|a\/c|air ?con|split|inverter|cooling|fridge|refrigerat)/i;
const HEATING = /\b(geyser|heater|gas|boiler)/i;

const cycleOf = (name) => RECURRING.find(([pattern]) => pattern.test(name || ''));

/**
 * history: this customer's bookings [{ service, category, company, companyName, status, createdAt }]
 * popular: [{ service, category, company, companyName, companySlug, bookings, rating }] in the city, most booked first
 * pairs: Map("categoryA") -> Map("categoryB" -> customers who booked both)
 */
function recommend({ history = [], popular = [], pairs = new Map(), city = '', now = new Date(), limit = 6 }) {
  const out = [];
  const seen = new Set();
  const push = (item) => {
    const key = `${item.company || ''}:${item.service}`;
    if (seen.has(key) || out.length >= limit * 2) return;
    seen.add(key);
    out.push(item);
  };
  const done = history.filter((row) => ['Completed', 'Paid'].includes(row.status));

  // 1. Due again, from the customer's own finished jobs.
  const lastByService = new Map();
  for (const row of done) {
    const previous = lastByService.get(row.service);
    if (!previous || new Date(row.createdAt) > new Date(previous.createdAt)) lastByService.set(row.service, row);
  }
  for (const row of lastByService.values()) {
    const cycle = cycleOf(row.service);
    if (!cycle) continue;
    const days = Math.floor((now - new Date(row.createdAt)) / 86400000);
    if (days >= cycle[1] * 0.9) push({ type: 'due_again', service: row.service, category: row.category, company: row.company, companyName: row.companyName, companySlug: row.companySlug, score: 100 + Math.min(days - cycle[1], 60), reason: `Your last ${cycle[2]} was ${days} days ago; it is usually done every ${cycle[1]} days.` });
  }

  // 2. Season: cooling before and during summer, heating before winter.
  const month = monthOf(now);
  const seasonal = month >= 4 && month <= 7 ? [COOLING, 'Summer is here: book AC and cooling service before the rush.'] : month >= 10 || month <= 1 ? [HEATING, 'Winter is coming: get the geyser or heater checked.'] : null;
  if (seasonal) {
    for (const row of popular.filter((item) => seasonal[0].test(item.service)).slice(0, 2)) push({ ...row, type: 'season', score: 80 + Math.min(row.bookings, 15), reason: seasonal[1] });
  }

  // 3. Customers who booked what you booked also booked…
  const myCategories = new Set(done.map((row) => row.category).filter(Boolean));
  const related = new Map();
  for (const category of myCategories) {
    for (const [other, count] of pairs.get(category) || []) {
      if (!myCategories.has(other) && count >= 2) related.set(other, Math.max(related.get(other) || 0, count));
    }
  }
  for (const [category, count] of [...related].sort((a, b) => b[1] - a[1]).slice(0, 2)) {
    const row = popular.find((item) => item.category === category);
    if (row) push({ ...row, type: 'related', score: 60 + Math.min(count, 20), reason: `Customers who booked ${[...myCategories][0]} often book ${category} too.` });
  }

  // 4. Baseline: popular in the city, skipping what the customer already uses.
  for (const row of popular) {
    if (myCategories.has(row.category) || out.some((item) => item.company === row.company)) continue;
    push({ ...row, type: 'popular', score: 40 + Math.min(row.bookings, 20) + (row.rating || 0), reason: row.bookings ? `Popular in ${city || 'your city'}: ${row.bookings} booking${row.bookings === 1 ? '' : 's'} recently${row.rating ? `, rated ${round(row.rating)}/5` : ''}.` : `Well rated in ${city || 'your city'}${row.rating ? `: ${round(row.rating)}/5` : ''}.` });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/** Co-occurrence of categories per customer: Map(category -> Map(other -> customers)). */
function categoryPairs(rows) {
  const byCustomer = new Map();
  for (const row of rows) {
    if (!row.customer || !row.category) continue;
    const id = String(row.customer);
    byCustomer.set(id, (byCustomer.get(id) || new Set()).add(row.category));
  }
  const pairs = new Map();
  for (const categories of byCustomer.values()) {
    for (const a of categories) {
      for (const b of categories) {
        if (a === b) continue;
        const inner = pairs.get(a) || new Map();
        inner.set(b, (inner.get(b) || 0) + 1);
        pairs.set(a, inner);
      }
    }
  }
  return pairs;
}

module.exports = { recommend, categoryPairs, cycleOf, RECURRING };
