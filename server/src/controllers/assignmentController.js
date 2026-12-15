const Booking = require('../models/Booking');
const Technician = require('../models/Technician');
const { coordsForLocation, offsetCoords, calculateDistanceKm } = require('../utils/geo');
const ml = require('../ml');
const { rankForBooking, scoreTechnician } = require('../services/dispatchEngine');
const { broadcastBooking } = require('../socket');
const { fulfillmentOf } = require('../config/fulfillment');

exports.getRecommendations = async (req, res) => {
  const bookingId = req.params.id;
  const { detected, recommendations } = await rankForBooking(bookingId, req.company._id);
  return res.json({ detected, recommendations });
};

exports.assignTechnician = async (req, res) => {
  const bookingId = req.params.id || req.body.bookingId;
  const technicianId = req.body.technicianId || req.body.techId;
  const booking = await Booking.findOne({ _id: bookingId, company: req.company._id });
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  if (!['Pending', 'Assigned'].includes(booking.status)) {
    return res.status(409).json({ message: 'Only pending or assigned bookings can be assigned' });
  }
  const unpaid = require('../payments/service').paymentBlocks(booking);
  if (unpaid) return res.status(409).json({ message: unpaid });

  const technician = await Technician.findOne({ _id: technicianId, company: req.company._id });
  if (!technician) return res.status(404).json({ message: 'Technician not found for this company' });
  if (technician.status === 'Off Duty') {
    return res.status(409).json({ message: 'Selected technician is Off Duty' });
  }

  const populated = await performAssignment(booking, technician, { companyId: req.company._id, byRole: 'company', explanation: req.body.explanation, etaMinutes: req.body.etaMinutes, vehicleLabel: req.body.vehicleLabel });
  return res.json({ booking: populated });
};

/**
 * Give the booking to the technician: Smart Dispatch labels, technician status,
 * live tracking and the status history. Used by the company (assign button) and by
 * the AI auto-dispatch when nobody from the company is available.
 */
async function performAssignment(booking, technician, { companyId, byRole = 'company', explanation = '', etaMinutes: etaInput, vehicleLabel } = {}) {
  // 6.3 labels: how Smart Dispatch scored this pick, recorded before the job starts.
  const activeJobs = await Booking.countDocuments({ company: companyId, technician: technician._id, status: { $in: ['Assigned', 'En Route', 'Arrived', 'In Progress'] }, _id: { $ne: booking._id } });
  const scored = scoreTechnician(technician.toObject(), booking, activeJobs);
  booking.set('outcome.dispatchFeatures', { ...scored.breakdown, heuristicScore: scored.overallScore });
  if (scored.learnedScore != null) booking.set('outcome.dispatchLearnedScore', scored.learnedScore);

  // Update old technician status if reassigned
  if (booking.technician && String(booking.technician) !== String(technician._id)) {
    await Technician.updateOne({ _id: booking.technician, company: companyId }, { status: 'Available' });
  }

  technician.status = 'On Job';
  await technician.save();

  booking.technician = technician._id;
  booking.status = 'Assigned';
  if (!fulfillmentOf(booking.fulfillment?.type).tracking) {
    booking.statusHistory.push({ status: 'Assigned', at: new Date(), byRole, note: `${technician.name} will handle this` });
    await booking.save();
    const populated = await booking.populate('technician', 'name status phone avatar rating skills');
    broadcastBooking(populated, 'booking:updated');
    return populated;
  }
  const etaMinutes = Math.min(Math.max(Number(etaInput || 30), 5), 240);
  const saved = booking.tracking?.destination;
  const destination = Number.isFinite(Number(saved?.lat)) && Number.isFinite(Number(saved?.lng))
    ? { lat: Number(saved.lat), lng: Number(saved.lng), label: saved.label || booking.location }
    : coordsForLocation(booking.location);
  const dispatchPoint = offsetCoords(destination, 0.035, -0.035, 'Technician dispatch point');
  booking.tracking = {
    ...(booking.tracking?.toObject ? booking.tracking.toObject() : booking.tracking),
    lat: booking.tracking?.lat || dispatchPoint.lat,
    lng: booking.tracking?.lng || dispatchPoint.lng,
    destination,
    etaMinutes,
    vehicleLabel: vehicleLabel || booking.tracking?.vehicleLabel || 'Dastak Service Vehicle',
    updatedAt: new Date(),
  };
  // Phase 6 labels: distance, the learned ETA in shadow mode, expected duration
  // and whether the technician came from the Smart Dispatch ranking.
  const techPoint = technician.currentLocation?.lat && technician.currentLocation?.lng ? technician.currentLocation : dispatchPoint;
  const distanceKm = calculateDistanceKm(techPoint, destination);
  const city = String(booking.location || '').split(',').map((part) => part.trim()).filter(Boolean).pop() || '';
  const predicted = ml.etaFor({ distanceKm, city });
  const service = booking.service ? await require('../models/Service').findById(booking.service).select('durationMinutes').lean() : null;
  booking.set('outcome.distanceKm', distanceKm);
  if (predicted.shadow != null) { booking.set('outcome.etaShadowMin', predicted.shadow); booking.set('outcome.etaModel', predicted.model); }
  booking.set('outcome.durationPredictedMin', ml.durationFor({ company: booking.company, service: booking.serviceSnapshot?.name, technician: technician._id, plannedMin: service?.durationMinutes }).minutes);
  booking.set('outcome.fromRecommendation', Boolean(explanation));
  const note = explanation || `Smart Dispatched to ${technician.name}`;
  booking.statusHistory.push({ status: 'Assigned', at: new Date(), byRole, note });
  await booking.save();

  const populatedBooking = await booking.populate('technician', 'name status phone avatar rating skills');
  broadcastBooking(populatedBooking, 'booking:updated');
  return populatedBooking;
}

exports.performAssignment = performAssignment;
