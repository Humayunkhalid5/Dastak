// Phase 6 company insights: demand forecast, reorder suggestions, at-risk
// bookings, expected job durations, review themes and model status.
const Booking = require('../models/Booking');
const Inventory = require('../models/Inventory');
const Review = require('../models/Review');
const MlModel = require('../models/MlModel');
const ml = require('../ml');
const { demandForecast, reorderSuggestions, noShowRisk } = require('../ml/forecast');
const { summarise, tagWithLlm } = require('../ml/reviewThemes');
const { pricingHints } = require('../ml/pricing');
const Service = require('../models/Service');
const Company = require('../models/Company');

/** 6.9: this business's active prices vs other approved businesses in the same city. */
async function pricingFor(company, demand) {
  const services = await Service.find({ company: company._id, status: 'Active' }).select('name category kind price').lean();
  if (!services.length || !company.city) return [];
  const peerCompanies = await Company.find({ city: company.city, approvalStatus: 'approved', _id: { $ne: company._id } }).select('_id').lean();
  const peers = await Service.find({ company: { $in: peerCompanies.map((row) => row._id) }, status: 'Active', category: { $in: [...new Set(services.map((row) => row.category))] } }).select('name category kind price').limit(5000).lean();
  const local = pricingHints(services, peers, demand);
  if (!local.some((row) => row.position === 'unknown')) return local.map((row) => ({ ...row, scope: 'city' }));
  // Too few similar prices in the city: compare with approved businesses across Pakistan instead, and say so.
  const wide = await Service.find({ company: { $ne: company._id }, status: 'Active', category: { $in: [...new Set(local.filter((row) => row.position === 'unknown').map((row) => row.category))] } }).select('name category kind price company').populate('company', 'approvalStatus').limit(5000).lean();
  const national = new Map(pricingHints(services, wide.filter((row) => row.company?.approvalStatus === 'approved'), demand).map((row) => [row.service, row]));
  return local.map((row) => {
    const other = row.position === 'unknown' ? national.get(row.service) : null;
    if (!other || other.position === 'unknown') return { ...row, scope: 'city' };
    return { ...other, scope: 'country', hint: `Few businesses in ${company.city} list this, so this compares with all of Pakistan. ${other.hint.replace('for your city', 'across Pakistan')}` };
  });
}

async function companyInsights(company, { now = new Date(), withLlm = false } = {}) {
  const id = company._id;
  const since = new Date(now.getTime() - 35 * 86400000);
  const [recent, inventory, upcoming, reviews, models] = await Promise.all([
    Booking.find({ company: id, createdAt: { $gte: since }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } }).select('serviceSnapshot.name materials createdAt status').lean(),
    Inventory.find({ company: id }).lean(),
    Booking.find({ company: id, status: { $in: ['Pending', 'Assigned'] }, scheduledAt: { $gte: now, $lte: new Date(now.getTime() + 7 * 86400000) }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } })
      .select('reference customer customerName scheduledAt createdAt paymentMethod pricing channel serviceSnapshot.name outcome.noShowRisk').sort({ scheduledAt: 1 }).limit(200).lean(),
    Review.find({ company: id }).select('rating comment createdAt').sort({ createdAt: -1 }).limit(300).lean(),
    MlModel.find({ active: true }).select('name version metrics sampleSize trainedAt').sort({ trainedAt: -1 }).lean(),
  ]);

  const demand = demandForecast(recent.map((row) => ({ service: row.serviceSnapshot?.name, createdAt: new Date(row.createdAt) })), { now });
  const usage = recent.flatMap((row) => (row.materials || []).map((item) => ({ name: item.name, quantity: item.quantity, at: new Date(row.createdAt) })));
  const reorder = reorderSuggestions(inventory, usage, { now, leadDays: Number(company.aiSettings?.supplierLeadDays) || 3 });

  // Customer history for risk, in two grouped queries.
  const customers = [...new Set(upcoming.map((row) => String(row.customer || '')).filter(Boolean))];
  const history = new Map();
  if (customers.length) {
    const rows = await Booking.aggregate([
      { $match: { customer: { $in: upcoming.map((row) => row.customer).filter(Boolean) } } },
      { $group: { _id: '$customer', total: { $sum: 1 }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'Cancelled'] }, 1, 0] } }, noShows: { $sum: { $cond: [{ $eq: ['$outcome.noShow', true] }, 1, 0] } } } },
    ]);
    rows.forEach((row) => history.set(String(row._id), { ...row, total: Math.max(0, row.total - 1) }));
  }
  const atRisk = upcoming.map((booking) => {
    const risk = noShowRisk(booking, history.get(String(booking.customer)) || {}, { now });
    return { reference: booking.reference, bookingId: booking._id, customer: booking.customerName, service: booking.serviceSnapshot?.name, scheduledAt: booking.scheduledAt, ...risk };
  }).filter((row) => row.level !== 'low').sort((a, b) => b.score - a.score).slice(0, 10);

  const tagged = withLlm ? await tagWithLlm(reviews, { company }) : new Map();
  const themes = summarise(reviews, tagged);

  return {
    generatedAt: now,
    mode: ml.mode(),
    demand: demand.slice(0, 8),
    pricing: (await pricingFor(company, demand)).slice(0, 20),
    reorder: reorder.slice(0, 12),
    atRisk,
    themes,
    reviewsAnalysed: reviews.length,
    models: models.map((model) => ({ name: model.name, version: model.version, trainedAt: model.trainedAt, samples: model.sampleSize, maeBaseline: model.metrics?.maeBaseline, maeModel: model.metrics?.maeModel })),
    dataNeeded: {
      completedJobs: await Booking.countDocuments({ company: id, 'outcome.actualDurationMin': { $exists: true } }),
      trackedTrips: await Booking.countDocuments({ company: id, 'outcome.actualTravelMin': { $exists: true } }),
    },
  };
}

exports.companyInsights = companyInsights;

exports.getInsights = async (req, res) => res.json(await companyInsights(req.company, { withLlm: req.query.themes === 'ai' }));
