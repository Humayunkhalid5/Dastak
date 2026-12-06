// 6.2 Job duration prediction. Baseline: Service.durationMinutes (default 60).
// Learned: median real duration per service (per company), adjusted by how
// fast each technician is compared with the median, shrunk toward the
// baseline while there are few jobs.
const { median, mae, round, timeSplit } = require('./features');

const VERSION = 'duration-median-v1';
const key = (row) => `${row.company}|${String(row.service || '').toLowerCase()}`;

/** samples: [{ company, service, technician, actualDurationMin, plannedMin, at }] */
function train(samples) {
  const rows = samples.filter((row) => Number.isFinite(row.actualDurationMin) && row.actualDurationMin > 0);
  const byService = {};
  for (const row of rows) (byService[key(row)] ||= []).push(row.actualDurationMin);
  const services = Object.fromEntries(Object.entries(byService).map(([k, values]) => [k, { median: median(values), n: values.length }]));
  const byTech = {};
  for (const row of rows) {
    const reference = services[key(row)]?.median;
    if (row.technician && reference) (byTech[row.technician] ||= []).push(row.actualDurationMin / reference);
  }
  const technicians = Object.fromEntries(Object.entries(byTech).filter(([, ratios]) => ratios.length >= 5).map(([id, ratios]) => [id, Math.min(Math.max(median(ratios), 0.6), 1.6)]));
  return { params: { services, technicians }, sampleSize: rows.length };
}

function predict(params, { company, service, technician, plannedMin = 60 } = {}) {
  const planned = Number(plannedMin) || 60;
  const stats = params?.services?.[key({ company, service })];
  if (!stats) return { minutes: Math.round(planned), model: 'baseline' };
  const weight = stats.n / (stats.n + 10);
  let minutes = planned + weight * (stats.median - planned);
  if (technician && params.technicians?.[technician]) minutes *= params.technicians[technician];
  return { minutes: Math.max(5, Math.round(minutes)), model: VERSION };
}

function evaluate(samples) {
  const usable = samples.filter((row) => Number.isFinite(row.actualDurationMin));
  const { train: older, test: newer } = timeSplit(usable);
  const { params } = train(older);
  return {
    model: VERSION, trainSize: older.length, testSize: newer.length,
    maeBaseline: round(mae(newer.map((row) => [Number(row.plannedMin) || 60, row.actualDurationMin]))),
    maeModel: round(mae(newer.map((row) => [predict(params, row).minutes, row.actualDurationMin]))),
  };
}

module.exports = { VERSION, train, predict, evaluate };
