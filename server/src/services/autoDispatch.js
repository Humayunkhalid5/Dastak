// AI auto-dispatch: when nobody from a company is available (owner set "away", no
// workspace open, or the business is closed), a job that has waited too long goes
// to the technician Smart Dispatch ranks best for THIS job: the right skills first,
// then distance, workload, rating and experience. The customer and the company are
// both told. Each booking is tried once; with no technician who fits, the company is
// told instead and nothing is assigned.
const Booking = require('../models/Booking');
const Company = require('../models/Company');
const Technician = require('../models/Technician');
const logger = require('../utils/logger');
const { rankForBooking } = require('./dispatchEngine');
const { resolveAvailability } = require('../ai/chatAgent/availability');
const { fulfillmentOf } = require('../config/fulfillment');

const READY_PAYMENT = [null, undefined, 'SERVICE_DELIVERED', 'EXEMPT'];

function notify(options) {
  const io = require('../realtime/emit').getIo?.() || null;
  return require('../controllers/notificationController').createNotification({ io, ...options }).catch(() => null);
}

async function onlineCount(companyId) {
  try { return Number(await require('../realtime/presence').onlineCount(companyId)) || 0; } catch { return 0; }
}

/** The best technician to give this job to now, or null. Pure apart from the ranking passed in. */
function pickTechnician(recommendations, technicians) {
  const byId = new Map(technicians.map((tech) => [String(tech._id), tech]));
  return recommendations.find((rec) => {
    const tech = byId.get(String(rec.technicianId));
    if (!tech || tech.status !== 'Available') return false;
    if (rec.activeJobs >= (tech.workloadCapacity || 5)) return false;
    return rec.fit === 'strong' || rec.fit === 'unknown';
  }) || null;
}

/** Try one booking. Returns 'assigned' | 'accepted' | 'no_match' | 'skipped'. */
async function dispatchOne(booking, company, now = new Date()) {
  const settings = company.aiSettings?.autoDispatch || {};
  if (settings.enabled === false) return 'skipped';
  const readySince = booking.raast?.serviceDeliveredAt || booking.createdAt;
  if (new Date(readySince).getTime() + (settings.waitMinutes || 10) * 60_000 > now.getTime()) return 'skipped';
  const availability = resolveAvailability(company, now, { onlineCount: await onlineCount(company._id) });
  if (availability.available) return 'skipped';

  const { detected, recommendations } = await rankForBooking(booking, company._id);
  const technicians = await Technician.find({ company: company._id, _id: { $in: recommendations.map((rec) => rec.technicianId) } });
  const pick = pickTechnician(recommendations, technicians);
  if (!pick && !fulfillmentOf(booking.fulfillment?.type).requiresStaff) {
    // Online / remote, pickup, in-store and delivery jobs do not need a named
    // technician to go ahead, so the AI accepts the job for the business instead
    // of leaving the customer at "Requested" until somebody comes back.
    const accepted = await Booking.findOneAndUpdate(
      { _id: booking._id, status: 'Pending', technician: null, 'aiDispatch.at': { $exists: false } },
      { $set: { status: 'Assigned', 'outcome.dispatchedAt': now, aiDispatch: { at: now, outcome: 'accepted', detected: detected.needs, reason: 'Accepted automatically: the team was not available' } },
        $push: { statusHistory: { status: 'Assigned', at: now, byRole: 'system', note: 'Accepted automatically while the team was away' } } },
      { new: true },
    );
    if (!accepted) return 'skipped';
    try { require('../socket').broadcastBooking(accepted, 'booking:updated'); } catch { /* no sockets */ }
    await notify({ recipientCompany: company._id, title: 'AI accepted a job', message: `Nobody from the team was available, so ${booking.reference} (${booking.serviceSnapshot?.name}) was accepted for you. Move it forward when you are back.`, type: 'booking', referenceId: booking.reference, link: '/company/bookings' });
    if (booking.customer) await notify({ recipientUser: booking.customer, title: 'Booking accepted', message: `${company.name} accepted ${booking.reference}.`, type: 'booking', referenceId: booking.reference, link: '/customer/bookings' });
    return 'accepted';
  }
  if (!pick) {
    const reason = detected.needs.length ? `No available technician has the skills this job needs (${detected.needs.join(', ')})` : 'No technician is available right now';
    await Booking.updateOne({ _id: booking._id, 'aiDispatch.at': { $exists: false } }, { $set: { aiDispatch: { at: now, outcome: 'no_match', detected: detected.needs, reason } } });
    await notify({ recipientCompany: company._id, title: 'Job waiting for a technician', message: `${booking.reference} (${booking.serviceSnapshot?.name}): ${reason}. Assign someone when you are back.`, type: 'booking', referenceId: booking.reference, link: '/company/dispatch' });
    return 'no_match';
  }

  // Claim the booking first so two sweeps (or a person and the AI) cannot both assign it.
  const claimed = await Booking.findOneAndUpdate(
    { _id: booking._id, status: 'Pending', technician: null, 'aiDispatch.at': { $exists: false } },
    { $set: { aiDispatch: { at: now, outcome: 'assigned', technician: pick.technicianId, detected: detected.needs, reason: pick.explanation } } },
    { new: true },
  );
  if (!claimed) return 'skipped';
  const technician = technicians.find((tech) => String(tech._id) === String(pick.technicianId));
  const { performAssignment } = require('../controllers/assignmentController');
  await performAssignment(claimed, technician, { companyId: company._id, byRole: 'system', explanation: `AI auto-dispatch (team not available): ${pick.explanation}`, etaMinutes: pick.etaMinutes });
  await notify({ recipientCompany: company._id, title: 'AI assigned a job', message: `Nobody from the team was available, so ${booking.reference} (${booking.serviceSnapshot?.name}) went to ${pick.name}. ${pick.explanation}`, type: 'booking', referenceId: booking.reference, link: '/company/dispatch' });
  if (booking.customer) await notify({ recipientUser: booking.customer, title: 'Technician assigned', message: `${pick.name} from ${company.name} will handle ${booking.reference}${pick.etaMinutes ? ` (about ${pick.etaMinutes} min away)` : ''}.`, type: 'booking', referenceId: booking.reference, link: '/customer/bookings' });
  return 'assigned';
}

/** Look at every waiting job once. */
async function autoDispatchSweep(now = new Date()) {
  const waiting = await Booking.find({
    status: 'Pending', technician: null, 'aiDispatch.at': { $exists: false },
    'raast.state': { $in: READY_PAYMENT },
    createdAt: { $lte: new Date(now.getTime() - 2 * 60_000) },
  }).sort({ createdAt: 1 }).limit(50);
  const companies = new Map();
  const counts = { assigned: 0, accepted: 0, no_match: 0, skipped: 0 };
  for (const booking of waiting) {
    const key = String(booking.company);
    if (!companies.has(key)) companies.set(key, await Company.findById(booking.company).lean());
    const company = companies.get(key);
    if (!company || company.approvalStatus !== 'approved') { counts.skipped += 1; continue; }
    try { counts[await dispatchOne(booking, company, now)] += 1; } catch (error) { counts.skipped += 1; logger.warn({ err: error.message, booking: booking.reference }, 'AI auto-dispatch failed'); }
  }
  return counts;
}

let timer = null;
function startAutoDispatchSweeper(intervalMs = 60_000) {
  if (timer) return;
  timer = setInterval(() => { autoDispatchSweep().catch((error) => logger.warn({ err: error.message }, 'auto-dispatch sweep failed')); }, intervalMs);
  timer.unref?.();
}

module.exports = { autoDispatchSweep, dispatchOne, pickTechnician, startAutoDispatchSweeper };
