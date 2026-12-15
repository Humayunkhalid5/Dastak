const { fulfillmentOf } = require('../config/fulfillment');
const Booking = require('../models/Booking');
const { coordsForLocation, offsetCoords } = require('../utils/geo');

function filterFor(req) {
  return req.user.role === 'customer'
    ? { customer: req.user._id }
    : { company: req.user.company?._id || req.user.company };
}

exports.getTracking = async (req, res) => {
  const booking = await Booking.findOne({ _id: req.params.id, ...filterFor(req) })
    .populate('technician', 'name phone avatar status currentLocation')
    .populate('company', 'name city location phone locationCoordinates')
    .select('reference status tracking technician vehicle company customer location serviceSnapshot pricing paymentMethod paymentStatus scheduledAt statusHistory notes updatedAt fulfillment quantity')
    .lean();
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  const stale = !booking.tracking?.updatedAt || Date.now() - new Date(booking.tracking.updatedAt).getTime() > 5 * 60 * 1000;
  // Prefer the exact coordinates the customer attached when booking.
  const saved = booking.tracking?.destination;
  const destination = Number.isFinite(Number(saved?.lat)) && Number.isFinite(Number(saved?.lng))
    ? { lat: Number(saved.lat), lng: Number(saved.lng), label: saved.label || booking.location || 'Service location' }
    : coordsForLocation(booking.location || booking.company?.city, booking.location || 'Service location');
  const origin = Number.isFinite(Number(booking.tracking?.lat)) && Number.isFinite(Number(booking.tracking?.lng))
    ? { lat: Number(booking.tracking.lat), lng: Number(booking.tracking.lng), label: 'Technician current location' }
    : offsetCoords(destination);
  // Where the business is: its saved map point, else its city.
  const [bizLng, bizLat] = booking.company?.locationCoordinates?.coordinates || [];
  const business = Number.isFinite(Number(bizLat)) && Number.isFinite(Number(bizLng))
    ? { lat: Number(bizLat), lng: Number(bizLng), label: booking.company?.name || 'Business' }
    : coordsForLocation(booking.company?.location || booking.company?.city, booking.company?.name || 'Business');
  return res.json({
    tracking: {
      business,
      ...booking.tracking,
      lat: origin.lat,
      lng: origin.lng,
      origin,
      destination,
      location: booking.location,
      service: booking.serviceSnapshot?.name,
      reference: booking.reference,
      status: booking.status,
      technician: booking.technician,
      vehicle: booking.vehicle,
      company: booking.company,
      pricing: booking.pricing,
      paymentMethod: booking.paymentMethod,
      paymentStatus: booking.paymentStatus,
      scheduledAt: booking.scheduledAt,
      statusHistory: booking.statusHistory,
      notes: booking.notes,
      fulfillment: booking.fulfillment?.type || 'onsite',
      quantity: booking.quantity || 1,
      stale,
    },
  });
};

exports.updateTracking = async (req, res) => {
  const booking = await Booking.findOne({ _id: req.params.id, company: req.company._id });
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  if (!['Assigned', 'En Route', 'Arrived', 'In Progress'].includes(booking.status)) return res.status(409).json({ message: 'Tracking is not available for this booking stage' });
  // Live map tracking only exists for on-site visits and deliveries.
  if (!fulfillmentOf(booking.fulfillment?.type || 'onsite').tracking) return res.status(409).json({ message: 'Live tracking is only used for on-site visits and deliveries' });
  const lat = Number(req.body.lat);
  const lng = Number(req.body.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return res.status(400).json({ message: 'Valid coordinates are required' });
  // Copy the stored destination into a plain object first: assigning a new
  // tracking object makes Mongoose drop the old nested value, which used to
  // fail every live update on bookings that already had a destination.
  const saved = booking.tracking?.destination;
  const destination = Number.isFinite(Number(saved?.lat)) && Number.isFinite(Number(saved?.lng))
    ? { lat: Number(saved.lat), lng: Number(saved.lng), label: saved.label || '' }
    : coordsForLocation(booking.location);
  booking.tracking = {
    lat,
    lng,
    destination,
    etaMinutes: Math.max(0, Number(req.body.etaMinutes || 0)),
    vehicleLabel: String(req.body.vehicleLabel || booking.vehicle?.label || ''),
    updatedAt: new Date(),
  };
  await booking.save();
  const io = req.app.get('io');
  if (io) io.to(`booking:${booking._id}`).emit('tracking:update', {
    bookingId: booking._id,
    tracking: { ...(booking.tracking?.toObject?.() || booking.tracking || {}), reference: booking.reference, location: booking.location },
    status: booking.status,
  });
  return res.json({ tracking: booking.tracking });
};
