// 6.4 demand forecast, 6.5 reorder suggestions and 6.6 no-show risk.
// Statistical, no training step: they work from the first week of data and
// improve as history grows.
const { weekdayOf, dayKey, isSummer, round } = require('./features');

const COOLING = /\b(ac|a\/c|air ?con|cooling|chiller|split|inverter|fridge|refrigerat|gas refill)/i;

/**
 * Next `days` days of expected bookings per service, from the same weekday
 * over the last 4 weeks (weighted toward recent weeks), with a summer uplift
 * for cooling services until enough summer history exists.
 * history: [{ service, createdAt }] for the last 28+ days.
 */
function demandForecast(history, { now = new Date(), days = 7 } = {}) {
  const services = [...new Set(history.map((row) => row.service).filter(Boolean))];
  const weekStart = (weeksAgo) => new Date(now.getTime() - weeksAgo * 7 * 86400000);
  const weights = [0.4, 0.3, 0.2, 0.1];
  const out = [];
  for (const service of services) {
    const rows = history.filter((row) => row.service === service);
    const perDay = [];
    for (let offset = 1; offset <= days; offset += 1) {
      const target = new Date(now.getTime() + offset * 86400000);
      let expected = 0;
      weights.forEach((weight, index) => {
        const from = weekStart(index + 1);
        const to = weekStart(index);
        const count = rows.filter((row) => row.createdAt >= from && row.createdAt < to && weekdayOf(row.createdAt) === weekdayOf(target)).length;
        expected += weight * count;
      });
      const summerHistory = rows.some((row) => isSummer(row.createdAt));
      if (COOLING.test(service) && isSummer(target) && !summerHistory) expected *= 1.5;
      perDay.push({ day: dayKey(target), expected: round(expected) });
    }
    const total = round(perDay.reduce((sum, day) => sum + day.expected, 0));
    const last7 = rows.filter((row) => row.createdAt >= weekStart(1)).length;
    if (total > 0 || last7 > 0) out.push({ service, expectedNext7Days: total, lastWeek: last7, trend: total > last7 * 1.15 ? 'up' : total < last7 * 0.85 ? 'down' : 'flat', perDay });
  }
  return out.sort((a, b) => b.expectedNext7Days - a.expectedNext7Days);
}

/**
 * "Reorder 20 x Copper pipe by Friday". usage: [{ name, quantity, at }] from
 * booking materials over the last 28 days. leadDays: supplier lead time.
 */
function reorderSuggestions(inventory, usage, { now = new Date(), leadDays = 3, coverDays = 14 } = {}) {
  const since = new Date(now.getTime() - 28 * 86400000);
  const used = new Map();
  for (const row of usage) {
    if (row.at < since) continue;
    const name = String(row.name || '').toLowerCase().trim();
    used.set(name, (used.get(name) || 0) + (Number(row.quantity) || 0));
  }
  const out = [];
  for (const item of inventory) {
    const daily = (used.get(String(item.name).toLowerCase().trim()) || used.get(String(item.sku || '').toLowerCase()) || 0) / 28;
    const needed = daily * (leadDays + coverDays);
    const safety = Math.max(item.reorderLevel || 0, Math.ceil(daily * leadDays));
    const daysLeft = daily > 0 ? item.quantity / daily : null;
    const low = item.quantity <= safety || (daysLeft !== null && daysLeft <= leadDays + 2);
    if (!low) continue;
    const quantity = Math.max(Math.ceil(needed + safety - item.quantity), item.reorderLevel || 1);
    const orderBy = daysLeft === null ? now : new Date(now.getTime() + Math.max(0, daysLeft - leadDays) * 86400000);
    out.push({
      sku: item.sku, name: item.name, inStock: item.quantity, unit: item.unit, dailyUse: round(daily, 2),
      daysLeft: daysLeft === null ? null : round(daysLeft), reorderQuantity: quantity, orderBy: dayKey(orderBy),
      estimatedCostPKR: Math.round(quantity * (item.unitCost || 0)),
      reason: daily > 0 ? `Uses about ${round(daily * 7)} ${item.unit || 'units'} a week; ${round(daysLeft)} days of stock left.` : `Below the reorder level of ${item.reorderLevel}.`,
    });
  }
  return out.sort((a, b) => (a.daysLeft ?? -1) - (b.daysLeft ?? -1));
}

/**
 * 0-1 chance a booking ends as a cancellation/no-show, from simple signals.
 * customerHistory: { total, cancelled, noShows } for this customer.
 */
function noShowRisk(booking, customerHistory = {}, { now = new Date() } = {}) {
  let score = 0.08;
  const reasons = [];
  const total = customerHistory.total || 0;
  if (total === 0) { score += 0.07; reasons.push('first booking'); }
  const cancelRate = total ? ((customerHistory.cancelled || 0) + 2 * (customerHistory.noShows || 0)) / total : 0;
  if (cancelRate >= 0.3) { score += 0.25; reasons.push('often cancels'); } else if (cancelRate > 0) score += 0.08;
  const leadDays = (new Date(booking.scheduledAt) - new Date(booking.createdAt || now)) / 86400000;
  if (leadDays > 7) { score += 0.12; reasons.push('booked more than a week ahead'); } else if (leadDays > 3) score += 0.05;
  const hour = new Date(new Date(booking.scheduledAt).getTime() + 5 * 3600000).getUTCHours();
  if (hour < 8 || hour >= 21) { score += 0.06; reasons.push('early or late slot'); }
  if (booking.paymentMethod === 'cash' && (booking.pricing?.finalTotal || 0) >= 15000) { score += 0.05; reasons.push('large cash job'); }
  if (booking.channel === 'whatsapp') score += 0.03;
  const value = Math.min(0.95, round(score, 2));
  return { score: value, level: value >= 0.35 ? 'high' : value >= 0.2 ? 'medium' : 'low', reasons };
}

module.exports = { demandForecast, reorderSuggestions, noShowRisk, COOLING };
