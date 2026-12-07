// Customer recommendations (Phase 6.10): GET /api/recommendations
const Booking = require('../models/Booking');
const Company = require('../models/Company');
const Service = require('../models/Service');
const { recommend, categoryPairs } = require('../ml/recommend');

const INQUIRY = 'General company inquiry';
const cache = new Map(); // city -> { at, popular, pairs }
const CACHE_MS = 10 * 60000;

async function activeServiceKeys(companyIds) {
  const rows = await Service.find({ company: { $in: companyIds }, status: 'Active' }).select('company name').lean();
  return new Set(rows.map((row) => `${row.company}:${row.name}`));
}

async function cityStats(city) {
  const hit = cache.get(city);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const companies = await Company.find({ approvalStatus: 'approved', ...(city ? { city } : {}) }).select('name slug rating').lean();
  const byId = new Map(companies.map((company) => [String(company._id), company]));
  const since = new Date(Date.now() - 90 * 86400000);
  const rows = await Booking.find({ company: { $in: companies.map((company) => company._id) }, createdAt: { $gte: since }, 'serviceSnapshot.name': { $ne: INQUIRY }, status: { $ne: 'Cancelled' } })
    .select('customer company serviceSnapshot.name serviceSnapshot.category').limit(20000).lean();
  const counts = new Map();
  for (const row of rows) {
    const key = `${row.company}:${row.serviceSnapshot?.name}`;
    const entry = counts.get(key) || { service: row.serviceSnapshot?.name, category: row.serviceSnapshot?.category, company: String(row.company), bookings: 0 };
    entry.bookings += 1;
    counts.set(key, entry);
  }
  // Only suggest services the business still offers.
  const active = await activeServiceKeys([...new Set([...counts.values()].map((row) => row.company))]);
  const popular = [...counts.values()].filter((row) => row.service && byId.has(row.company) && active.has(`${row.company}:${row.service}`))
    .map((row) => ({ ...row, companyName: byId.get(row.company).name, companySlug: byId.get(row.company).slug, rating: byId.get(row.company).rating || 0 }))
    .sort((a, b) => b.bookings - a.bookings || b.rating - a.rating).slice(0, 60);
  // Few recent bookings (a new city or a new marketplace): fill up with well-rated businesses' services.
  if (popular.length < 12) {
    const used = new Set(popular.map((row) => `${row.company}:${row.service}`));
    const rated = companies.filter((company) => company.rating >= 4).sort((a, b) => b.rating - a.rating).slice(0, 30);
    const services = await Service.find({ company: { $in: rated.map((company) => company._id) }, status: 'Active' }).select('company name category').limit(300).lean();
    const firstPerCompany = new Map();
    for (const service of services) if (!firstPerCompany.has(String(service.company))) firstPerCompany.set(String(service.company), service);
    for (const company of rated) {
      const service = firstPerCompany.get(String(company._id));
      if (!service || used.has(`${company._id}:${service.name}`)) continue;
      popular.push({ service: service.name, category: service.category, company: String(company._id), companyName: company.name, companySlug: company.slug, rating: company.rating || 0, bookings: 0 });
    }
  }
  const pairs = categoryPairs(rows.map((row) => ({ customer: row.customer, category: row.serviceSnapshot?.category })));
  const stats = { at: Date.now(), popular, pairs };
  cache.set(city, stats);
  return stats;
}

exports.forCustomer = async (req, res) => {
  const city = String(req.query.city || req.user.city || '').trim().slice(0, 80);
  const [history, stats] = await Promise.all([
    Booking.find({ customer: req.user._id, 'serviceSnapshot.name': { $ne: INQUIRY } }).select('company serviceSnapshot.name serviceSnapshot.category status createdAt').populate('company', 'name slug approvalStatus').sort({ createdAt: -1 }).limit(200).lean(),
    cityStats(city),
  ]);
  const offered = await activeServiceKeys([...new Set(history.map((row) => String(row.company?._id)).filter(Boolean))]);
  const rows = history.filter((row) => row.company?.approvalStatus === 'approved' && offered.has(`${row.company._id}:${row.serviceSnapshot?.name}`)).map((row) => ({
    service: row.serviceSnapshot?.name, category: row.serviceSnapshot?.category, company: String(row.company._id), companyName: row.company.name, companySlug: row.company.slug, status: row.status, createdAt: row.createdAt,
  }));
  const items = recommend({ history: rows, popular: stats.popular, pairs: stats.pairs, city });
  return res.json({ city, items: items.map(({ score, ...item }) => item) });
};

exports._clearCache = () => cache.clear();
