const Booking = require('../models/Booking');
const Technician = require('../models/Technician');
const Service = require('../models/Service');
const { coordsForLocation, offsetCoords, calculateDistanceKm } = require('../utils/geo');
const { detectNeeds, matchTechnician } = require('./skillMatch');

function calculateWorkloadLevel(activeJobs) {
  if (activeJobs === 0) return { score: 100, label: 'Low' };
  if (activeJobs === 1) return { score: 80, label: 'Moderate' };
  if (activeJobs === 2) return { score: 50, label: 'High' };
  return { score: 20, label: 'Critical' };
}

/**
 * Score one technician for one booking. `context` comes from rankForBooking:
 * { detected } = the skills this job needs (from the company's own services and
 * technicians), and pastJobs = jobs of this service the technician already finished.
 */
function scoreTechnician(technician, booking, activeJobs = 0, context = {}) {
  const destCoords = coordsForLocation(booking.location);
  const techPoint = technician.currentLocation?.lat && technician.currentLocation?.lng
    ? { lat: technician.currentLocation.lat, lng: technician.currentLocation.lng }
    : offsetCoords(destCoords, 0.02, -0.02);

  const distanceKm = calculateDistanceKm(techPoint, destCoords);
  // Heuristic distanceKm * 3.5 + 5, or the learned model when ML_MODE=live (Phase 6.1).
  const city = String(booking.location || '').split(',').map((part) => part.trim()).filter(Boolean).pop() || '';
  const eta = require('../ml').etaFor({ distanceKm, city });
  const etaMinutes = eta.minutes;

  const detected = context.detected || detectNeeds(booking, { technicians: [technician] });
  const skill = matchTechnician(technician, detected, { pastJobs: context.pastJobs || 0 });
  const skillMatchScore = skill.score;
  const distanceScore = Math.max(10, Math.round(100 - (distanceKm * 6)));
  const workload = calculateWorkloadLevel(activeJobs);
  const ratingScore = Math.round(((technician.rating || 4.0) / 5) * 100);
  const experienceScore = Math.min(100, Math.round(((technician.experienceYears || 1) / 8) * 100));

  const availabilityBonus = technician.status === 'Available' ? 100 : (technician.status === 'On Job' ? 40 : 0);

  const breakdownScores = { skillMatchScore, distanceScore, workloadScore: workload.score, ratingScore, experienceScore };
  // 6.3 learned ranking: probability (0-100) that this assignment ends well; null until a model is active.
  const learnedScore = require('../ml').dispatchScore(breakdownScores);

  const overallScore = Number((
    (skillMatchScore * 0.35) +
    (distanceScore * 0.25) +
    (workload.score * 0.20) +
    (ratingScore * 0.10) +
    (experienceScore * 0.10)
  ).toFixed(1));

  const skillLine = skill.fit === 'unknown' ? `has a ${skillMatchScore}% general fit`
    : skill.matched.length ? `has the skills this job needs (${skill.matched.join(', ')})${skill.missing.length ? ` but not ${skill.missing.join(', ')}` : ''}`
      : skill.roleMatch ? `works as ${technician.role}, close to this job, but has none of its skills listed` : `does not have the skills this job needs (${detected.needs.join(', ')})`;
  const historyLine = context.pastJobs ? `, and has done this service ${context.pastJobs} time${context.pastJobs === 1 ? '' : 's'} before` : '';
  const explanation = `${technician.name} ${skillLine}${historyLine}. ${distanceKm} km away (~${etaMinutes} min ETA), ${workload.label.toLowerCase()} workload (${activeJobs} active job${activeJobs === 1 ? '' : 's'}), rated ${technician.rating || 'N/A'}/5.`;

  return {
    technicianId: technician._id,
    techId: technician.techId,
    name: technician.name,
    role: technician.role || 'Specialist',
    phone: technician.phone || '',
    avatar: technician.avatar || '',
    skills: technician.skills || [],
    rating: technician.rating || 0,
    experienceYears: technician.experienceYears || 1,
    status: technician.status,
    activeJobs,
    distanceKm,
    etaMinutes,
    etaShadowMinutes: eta.shadow,
    overallScore,
    learnedScore,
    fit: skill.fit,
    matchedSkills: skill.matched,
    missingSkills: skill.missing,
    pastJobs: context.pastJobs || 0,
    breakdown: {
      skillMatchScore,
      distanceScore,
      workloadScore: workload.score,
      workloadLevel: workload.label,
      ratingScore,
      experienceScore,
      availabilityBonus,
    },
    explanation,
  };
}

const FIT_ORDER = { strong: 0, unknown: 1, partial: 2, none: 3 };
const ACTIVE = ['Assigned', 'En Route', 'Arrived', 'In Progress'];

/**
 * Rank this company's technicians for one booking.
 * Returns { detected, recommendations }: detected is what the job needs, in the company's
 * own skill names. Technicians with the needed skills always come before those without;
 * inside each group the weighted (or learned) score decides.
 */
async function rankForBooking(bookingOrId, companyId) {
  const booking = bookingOrId && bookingOrId._id ? bookingOrId : await Booking.findOne({ _id: bookingOrId, company: companyId });
  if (!booking) throw new Error('Booking not found');
  const company = booking.company?._id || booking.company;

  const [technicians, service] = await Promise.all([
    Technician.find({ company: companyId }).lean(),
    booking.service ? Service.findOne({ _id: booking.service, company: companyId }).select('name category description').lean() : null,
  ]);
  const detected = detectNeeds(booking, { service, technicians });
  const onDuty = technicians.filter((tech) => tech.status !== 'Off Duty');
  if (!onDuty.length) return { detected, recommendations: [] };

  const [activeBookings, history] = await Promise.all([
    Booking.aggregate([
      { $match: { company, status: { $in: ACTIVE } } },
      { $group: { _id: '$technician', count: { $sum: 1 } } },
    ]),
    // Who already finished this same service for the company (experience with the exact job).
    Booking.aggregate([
      { $match: { company, status: { $in: ['Completed', 'Paid'] }, technician: { $ne: null }, 'serviceSnapshot.name': booking.serviceSnapshot?.name } },
      { $group: { _id: '$technician', count: { $sum: 1 } } },
    ]),
  ]);
  const countMap = (rows) => rows.reduce((map, item) => { if (item._id) map[String(item._id)] = item.count; return map; }, {});
  const activeJobMap = countMap(activeBookings);
  const pastMap = countMap(history);

  const scored = onDuty.map((tech) => scoreTechnician(tech, booking, activeJobMap[String(tech._id)] || 0, { detected, pastJobs: pastMap[String(tech._id)] || 0 }));

  // ML_MODE=live with an active model ranks by the learned score; otherwise the weighted score (shadow keeps both visible).
  const learned = require('../ml').mode() === 'live' && scored.every((row) => row.learnedScore != null);
  scored.sort((a, b) => (FIT_ORDER[a.fit] - FIT_ORDER[b.fit]) || (learned ? b.learnedScore - a.learnedScore : 0) || b.overallScore - a.overallScore);
  return { detected, recommendations: scored };
}

/** Older callers: just the ranked list. */
async function rankTechniciansForBooking(bookingId, companyId) {
  return (await rankForBooking(bookingId, companyId)).recommendations;
}

module.exports = {
  scoreTechnician,
  rankForBooking,
  rankTechniciansForBooking,
};
