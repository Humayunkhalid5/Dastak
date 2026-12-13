const crypto = require('crypto');
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const Company = require('../models/Company');
const Service = require('../models/Service');
const Technician = require('../models/Technician');
const Customer = require('../models/Customer');
const { generateInvoiceForBooking } = require('./invoiceController');
const { createNotification } = require('./notificationController');
const { broadcastBooking } = require('../socket');
const { fulfillmentOf, nextStatusFor } = require('../config/fulfillment');
const { fulfillmentOptionsFor, getWorkspace } = require('../config/companyWorkspace');

// Default (on-site) order, kept for callers that do not know the booking's fulfilment.
const nextStatus = {
  Pending: 'Assigned',
  Assigned: 'En Route',
  'En Route': 'Arrived',
  Arrived: 'In Progress',
  'In Progress': 'Completed',
  Completed: 'Paid',
};
const fulfillmentTypeOf = (booking) => booking?.fulfillment?.type || 'onsite';

function normalizeStatus(value) {
  const input = String(value || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  return Booking.lifecycle.find((status) => status.toLowerCase() === input) || null;
}

function accessFilter(req) {
  if (req.user.role === 'customer') return { customer: req.user._id };
  if (req.user.role === 'company') return { company: req.user.company?._id || req.user.company };
  return {};
}

function parseScheduledAt(body) {
  if (body.scheduledAt) return new Date(body.scheduledAt);
  const date = body.scheduledDate || new Date().toISOString().slice(0, 10);
  const time = body.scheduledTime || '09:00';
  return new Date(`${date}T${time}:00`);
}

function bookingLocation(req, company, fulfillment) {
  // Pickup, in-store and remote jobs happen at (or from) the business itself.
  if (!fulfillmentOf(fulfillment).needsAddress) return company.location ? `${company.name} · ${company.location}` : company.name;
  const value = req.body.location;
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 300);
  if (value && typeof value === 'object') return [value.address, value.area, value.city].filter((part) => typeof part === 'string' && part.trim()).join(', ').slice(0, 300);
  return req.user.address || company.location;
}

async function resolveCompany(identifier) {
  if (!identifier) return null;
  const filter = mongoose.isValidObjectId(identifier) ? { _id: identifier } : { slug: identifier };
  return Company.findOne({ ...filter, approvalStatus: 'approved' });
}

/**
 * The lines of a new booking. Prices always come from the business's own
 * services or offers, never from the request.
 */
async function resolveItems(req, company) {
  const fail = (message, status = 400) => { const error = new Error(message); error.status = status; throw error; };
  const raw = Array.isArray(req.body.items) && req.body.items.length
    ? req.body.items
    : [{ serviceId: req.body.serviceId, serviceName: typeof req.body.service === 'object' ? req.body.service?.name : req.body.serviceName || req.body.service, quantity: req.body.quantity }];
  if (raw.length > 20) fail('A booking can hold up to 20 items');
  const offerIds = [];
  const wanted = new Map(); // service id -> quantity
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') fail('Choose an active service from this company');
    if (entry.offerId) { offerIds.push(String(entry.offerId)); continue; }
    let found = null;
    if (entry.serviceId && mongoose.isValidObjectId(entry.serviceId)) found = await Service.findOne({ _id: entry.serviceId, company: company._id, status: 'Active' }).lean();
    if (!found && typeof entry.serviceName === 'string' && entry.serviceName) found = await Service.findOne({ company: company._id, name: entry.serviceName, status: 'Active' }).lean();
    if (!found) fail('Choose an active service from this company');
    const qty = Math.round(Number(entry.quantity || 1));
    // Products and services priced per unit (per metre, per hour...) take a quantity; others are one job.
    const perUnit = found.kind === 'product' || Boolean(found.unit);
    const quantity = perUnit ? Math.min(Math.max(Number.isFinite(qty) ? qty : 1, 1), 999) : 1;
    const key = String(found._id);
    wanted.set(key, { service: found, quantity: Math.min(999, (wanted.get(key)?.quantity || 0) + quantity) });
  }
  if (offerIds.length && req.user.role !== 'customer') fail('Only the customer can book a special offer');
  const offers = require('./offerController');
  // Checked now (read only); reserved just before the booking is written.
  const uniqueOffers = [...new Set(offerIds)];
  const found = uniqueOffers.length ? await offers.findOpen(uniqueOffers, { customerId: req.user._id, companyId: company._id }) : [];
  let reserved = [];
  const items = [
    ...found.map((offer) => ({ service: offer.basedOn || null, offer: offer._id, name: offer.title, details: offer.details || '', category: 'Special offer', kind: 'service', unit: offer.unit || '', price: offer.price, quantity: offer.quantity || 1, total: offer.price })),
    ...[...wanted.values()].map(({ service, quantity }) => ({ service: service._id, name: service.name, details: '', category: service.category || '', kind: service.kind || 'service', unit: service.unit || '', price: service.price, quantity, total: Math.round(service.price * quantity * 100) / 100 })),
  ];
  if (!items.length) fail('Choose an active service from this company');
  const firstService = items.find((item) => item.service)?.service || null;
  return {
    items,
    service: firstService ? { _id: firstService } : null,
    reserve: async () => { reserved = uniqueOffers.length ? await offers.reserve(uniqueOffers, { customerId: req.user._id, companyId: company._id }) : []; },
    release: () => offers.release(reserved),
    attach: async (bookingId) => {
      if (reserved.length) await require('../models/CustomOffer').updateMany({ _id: { $in: reserved.map((offer) => offer._id) } }, { $set: { booking: bookingId } });
    },
  };
}

exports.createBooking = async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey || null;
  if (idempotencyKey && req.user.role === 'customer') {
    const existing = await Booking.findOne({ customer: req.user._id, idempotencyKey });
    if (existing) return res.status(200).json({ booking: existing, idempotentReplay: true });
  }

  const company = req.user.role === 'company'
    ? await Company.findById(req.user.company?._id || req.user.company)
    : await resolveCompany(req.body.companyId || req.body.company);
  if (!company || company.approvalStatus !== 'approved') return res.status(404).json({ message: 'Approved company not found' });

  // One or more services, products or special offers. Older clients send a
  // single serviceId/serviceName (+ quantity); the booking form sends items[].
  let lines;
  try { lines = await resolveItems(req, company); } catch (error) { return res.status(error.status || 400).json({ message: error.message }); }
  const service = lines.service;
  const items = lines.items;

  const offered = fulfillmentOptionsFor(company);
  const fulfillment = req.body.fulfillment?.type || req.body.fulfillment || offered[0];
  if (typeof fulfillment !== 'string' || !offered.includes(fulfillment)) return res.status(400).json({ message: `${company.name} offers: ${offered.map((type) => fulfillmentOf(type).label).join(', ')}` });
  if (fulfillmentOf(fulfillment).needsAddress && req.user.role === 'customer' && !String(req.body.location?.address || req.body.location || req.user.address || '').trim()) {
    return res.status(400).json({ message: fulfillment === 'delivery' ? 'Add the delivery address' : 'Add the address where the work should happen' });
  }
  const quantity = items[0].quantity;
  const fee = fulfillment === 'delivery' ? Number(company.deliveryFee || 0) : 0;

  // Urgent: as soon as possible, so the time is now and the business is told it is urgent.
  const urgent = req.body.urgent === true || req.body.urgent === 'true';
  const scheduledAt = urgent ? new Date() : parseScheduledAt(req.body);
  if (Number.isNaN(scheduledAt.getTime())) return res.status(400).json({ message: 'A valid booking date and time is required' });
  if (req.user.role === 'customer' && scheduledAt.getTime() < Date.now() - 15 * 60 * 1000) return res.status(400).json({ message: 'Choose a time in the future for this booking' });
  // Only the business adds materials (with its own prices); a customer's request cannot change the bill.
  const finite = (value, fallback, min, max) => { const number = Number(value); return Number.isFinite(number) ? Math.min(Math.max(number, min), max) : fallback; };
  let materials = req.user.role === 'company' && Array.isArray(req.body.materials) ? req.body.materials.slice(0, 50).map((item) => ({
    name: String(item?.name || '').slice(0, 120),
    quantity: finite(item?.quantity || 1, 1, 1, 10_000),
    unitPrice: finite(item?.unitPrice || 0, 0, 0, 10_000_000),
  })) : [];
  // Customers may add extras from the business's own stock: chosen by id, priced by the business.
  if (req.user.role === 'customer' && Array.isArray(req.body.addOns) && req.body.addOns.length) {
    const Inventory = require('../models/Inventory');
    const wantedAddOns = req.body.addOns.slice(0, 50).filter((entry) => mongoose.isValidObjectId(entry?.inventoryId));
    const stock = await Inventory.find({ _id: { $in: wantedAddOns.map((entry) => entry.inventoryId) }, company: company._id }).lean();
    const byId = new Map(stock.map((item) => [String(item._id), item]));
    materials = wantedAddOns.map((entry) => {
      const item = byId.get(String(entry.inventoryId));
      const qty = Math.round(finite(entry.quantity, 0, 0, 999));
      if (!item || qty < 1) return null;
      return { name: item.name, quantity: item.quantity > 0 ? Math.min(qty, item.quantity) : qty, unitPrice: Number(item.unitPrice || 0) };
    }).filter(Boolean);
  }
  const materialsTotal = materials.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const serviceTotal = Math.round(items.reduce((sum, item) => sum + item.total, 0) * 100) / 100;
  // No tax on bookings (the business's choice). BOOKING_TAX_RATE=0.085 brings it back.
  const tax = Math.round((serviceTotal + materialsTotal) * (Number(process.env.BOOKING_TAX_RATE) || 0));
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const customerName = req.user.role === 'customer' ? req.user.name : text(req.body.customerName, 80);
  let customerEmail = req.user.role === 'customer' ? req.user.email : text(req.body.customerEmail, 254);
  if (!customerName) return res.status(400).json({ message: 'Customer name is required' });
  // A business booking for a walk-in or phone customer types these in, so they get the same checks as every other form.
  const customerPhone = req.user.role === 'customer' ? (req.user.phone || '') : text(req.body.customerPhone, 30);
  if (req.user.role !== 'customer') {
    const { phoneProblem, emailProblem, textProblem, firstProblem, normalizeEmail } = require('../utils/credentials');
    const problem = firstProblem(
      textProblem(customerName, { label: 'Customer name', required: true, min: 2, max: 80 }),
      emailProblem(customerEmail, { label: 'Customer email' }),
      phoneProblem(customerPhone),
    );
    if (problem) return res.status(400).json({ message: problem });
    if (customerEmail) customerEmail = normalizeEmail(customerEmail);
  }
  try { await lines.reserve(); } catch (error) { return res.status(error.status || 409).json({ message: error.message }); }

  const first = items[0];
  const summaryName = items.length > 1 ? `${first.name} + ${items.length - 1} more` : first.name;
  let booking;
  try {
  booking = await Booking.create({
    reference: `DST-${new Date().getFullYear()}-${crypto.randomInt(100000, 999999)}`,
    customer: req.user.role === 'customer' ? req.user._id : null,
    company: company._id,
    service: service?._id || null,
    serviceSnapshot: { name: summaryName, category: first.category, price: first.price, kind: first.kind, unit: first.unit },
    items,
    urgent,
    quantity,
    fulfillment: { type: fulfillment, fee },
    customerName,
    customerEmail: customerEmail || '',
    customerPhone,
    vehicle: { label: text(req.body.vehicle?.label ?? req.body.vehicleLabel, 120), registration: text(req.body.vehicle?.registration, 40), make: text(req.body.vehicle?.make, 60), model: text(req.body.vehicle?.model, 60) },
    materials,
    pricing: { serviceTotal, materialsTotal, fee, tax, finalTotal: serviceTotal + materialsTotal + fee + tax },
    scheduledAt,
    location: bookingLocation(req, company, fulfillment),
    paymentMethod: ['cash', 'card'].includes(req.body.paymentMethod) ? req.body.paymentMethod : 'cash',
    paymentStatus: req.body.paymentMethod === 'card' ? 'pending' : 'unpaid',
    notes: String(req.body.notes || req.body.problemDetails || '').trim().slice(0, 2000),
    ...(fulfillmentOf(fulfillment).needsAddress && Math.abs(Number(req.body.coordinates?.lat)) <= 90 && Math.abs(Number(req.body.coordinates?.lng)) <= 180
      ? { tracking: { destination: { lat: Number(req.body.coordinates.lat), lng: Number(req.body.coordinates.lng), label: bookingLocation(req, company, fulfillment) } } }
      : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
    statusHistory: [{ status: 'Pending', at: new Date(), byRole: req.user.role, note: urgent ? 'Urgent: as soon as possible' : '' }],
  });
  } catch (error) {
    await lines.release();
    throw error;
  }
  await lines.attach(booking._id);

  // Phase 6.6: no-show risk at booking time, stored as a label for later evaluation.
  if (booking.customer) {
    const [total, cancelled, noShows] = await Promise.all([
      Booking.countDocuments({ customer: booking.customer, _id: { $ne: booking._id } }),
      Booking.countDocuments({ customer: booking.customer, status: 'Cancelled' }),
      Booking.countDocuments({ customer: booking.customer, 'outcome.noShow': true }),
    ]);
    const risk = require('../ml/forecast').noShowRisk(booking, { total, cancelled, noShows });
    await Booking.updateOne({ _id: booking._id }, { $set: { 'outcome.noShowRisk': risk.score } });
  }

  await Customer.findOneAndUpdate(
    { company: company._id, email: String(customerEmail || '').toLowerCase() },
    { $set: { name: customerName, phone: customerPhone }, $setOnInsert: { customerId: `CUST-${crypto.randomInt(100000, 999999)}` } },
    { upsert: Boolean(customerEmail), new: true, setDefaultsOnInsert: true }
  );
  // Free Raast prepayment: customers pay before the business starts; the owner's test account is exempt.
  const payments = require('../payments/service');
  if (payments.needsPrepayment(req.user, booking.pricing.finalTotal)) await payments.openPayment(booking);
  else if (req.user.role === 'customer' && req.user.paymentExempt) {
    booking.raast = { state: 'EXEMPT', baseAmount: booking.pricing.finalTotal };
    await booking.save();
  }
  const awaitingPayment = booking.raast?.state === 'PENDING_PAYMENT';

  const populatedBooking = await booking.populate(['company', 'service']);
  const io = req.app.get('io');

  // Emit Notification to Company
  await createNotification({
    recipientCompany: company._id,
    title: `${urgent ? 'Urgent: ' : ''}${fulfillment === 'delivery' || fulfillment === 'pickup' ? 'New order' : 'New request'}`,
    message: `${booking.reference} from ${customerName}: ${items.map((item) => `${item.quantity > 1 ? `${item.quantity} × ` : ''}${item.name}`).join(', ')} (${fulfillmentOf(fulfillment).label.toLowerCase()})${urgent ? ', needed as soon as possible' : ''}.${awaitingPayment ? ' Waiting for the customer to pay; you can start once it is confirmed.' : ''}`,
    type: 'booking',
    referenceId: booking.reference,
    link: '/company/bookings',
    io,
  });

  broadcastBooking(populatedBooking, 'booking:created');
  const payment = booking.raast?.state ? await payments.paymentView(booking) : { required: false };
  return res.status(201).json({ booking: populatedBooking, payment });
};

exports.getMyBookings = async (req, res) => {
  // Newest first, capped so very large accounts stay fast (Phase 5.11).
  // ?limit= up to 2000; ?before=<ISO date> pages further back.
  const limit = Math.min(2000, Math.max(1, Number.parseInt(req.query.limit, 10) || 1000));
  const filter = accessFilter(req);
  const before = req.query.before ? new Date(String(req.query.before)) : null;
  if (before && !Number.isNaN(before.getTime())) filter.createdAt = { $lt: before };
  const bookings = await Booking.find(filter)
    .populate('company', 'name slug logo city phone')
    .populate('technician', 'name phone status avatar skills rating')
    .sort({ createdAt: -1 })
    .limit(limit + 1)
    .lean();
  const hasMore = bookings.length > limit;
  if (hasMore) bookings.length = limit;
  return res.json({ bookings, hasMore, nextBefore: hasMore ? bookings[bookings.length - 1].createdAt : null });
};

exports.getBooking = async (req, res) => {
  const lookup = mongoose.isValidObjectId(req.params.id) ? { _id: req.params.id } : { reference: req.params.id };
  const booking = await Booking.findOne({ ...lookup, ...accessFilter(req) })
    .populate('company', 'name slug logo city phone')
    .populate('technician', 'name phone status avatar currentLocation skills rating')
    .lean();
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  return res.json({ booking });
};

exports.updateBooking = async (req, res) => {
  const booking = await Booking.findOne({ _id: req.params.id, ...accessFilter(req) });
  if (!booking) return res.status(404).json({ message: 'Booking not found' });
  const requestedStatus = normalizeStatus(req.body.status);

  // Whoever cancels must say why; the other side and the Super Admin see it.
  const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().replace(/\s+/g, ' ') : '';
  const reasonProblem = reason.length < 5 ? 'Tell us why you are cancelling (at least 5 characters)' : reason.length > 500 ? 'Keep the reason under 500 characters' : null;
  if (req.user.role === 'customer') {
    if (requestedStatus !== 'Cancelled' || !['Pending', 'Assigned'].includes(booking.status)) return res.status(409).json({ message: 'Customers can only cancel pending or assigned bookings' });
    if (reasonProblem) return res.status(400).json({ message: reasonProblem });
    booking.status = 'Cancelled';
    booking.cancellationReason = reason;
    booking.cancelledBy = 'customer';
  } else {
    if (requestedStatus === 'Cancelled') {
      if (['Paid', 'Cancelled'].includes(booking.status)) return res.status(409).json({ message: 'This booking is already terminal' });
      if (reasonProblem) return res.status(400).json({ message: reasonProblem.replace('Tell us why you are cancelling', 'A cancellation reason is required') });
      booking.status = 'Cancelled';
      booking.cancellationReason = reason;
      booking.cancelledBy = 'company';
    } else if (requestedStatus) {
      const unpaid = require('../payments/service').paymentBlocks(booking);
      if (unpaid) return res.status(409).json({ message: unpaid });
      const type = fulfillmentTypeOf(booking);
      const expected = nextStatusFor(type, booking.status);
      if (expected !== requestedStatus) return res.status(409).json({ message: `The next valid status is ${expected || 'none'}` });
      if (requestedStatus === 'Paid') return res.status(409).json({ message: 'Record the payment to mark this booking paid' });
      // Only on-site visits need a named staff member before they can start,
      // and only when the business manages staff in Dastak at all.
      const company = await Company.findById(booking.company).select('businessCategory fulfillmentOptions').lean();
      if (requestedStatus === 'Assigned' && fulfillmentOf(type).requiresStaff && getWorkspace(company).modules.workforce && !booking.technician) {
        return res.status(409).json({ message: 'Assign an available staff member first' });
      }
      booking.status = requestedStatus;
    }
  }

  // A cancelled booking's open payment code is closed so a late transfer is not matched to it.
  if (booking.status === 'Cancelled' && booking.raast?.state === 'PENDING_PAYMENT') booking.raast.state = 'EXPIRED';
  if (requestedStatus) booking.statusHistory.push({ status: booking.status, at: new Date(), byRole: req.user.role, note: req.body.note || '' });
  if (['Completed', 'Cancelled'].includes(booking.status) && booking.technician) {
    await Technician.updateOne({ _id: booking.technician, company: booking.company }, { status: 'Available', $inc: { completedJobsCount: booking.status === 'Completed' ? 1 : 0 } });
  }

  // Auto-generate Invoice if Completed or Paid
  if (['Completed', 'Paid'].includes(booking.status)) {
    await generateInvoiceForBooking(booking._id).catch((err) => console.error('Auto invoice failed:', err.message));
  }

  await booking.save();
  const populatedBooking = await booking.populate('technician', 'name status');
  const io = req.app.get('io');

  const cancelled = requestedStatus === 'Cancelled';
  // A customer's cancellation (with the reason) goes to the business.
  if (cancelled && req.user.role === 'customer') {
    await createNotification({
      recipientCompany: booking.company,
      title: 'Booking cancelled by the customer',
      message: `${booking.reference} (${booking.serviceSnapshot?.name || 'booking'}) was cancelled by ${booking.customerName}. Reason: ${booking.cancellationReason}`,
      type: 'status_change',
      referenceId: booking.reference,
      link: '/company/bookings',
      io,
    });
  }
  // Every cancellation shows up live in the Super Admin console.
  if (cancelled) {
    try { require('../realtime/emit').emitTo('super-admins', 'platform:updated', { type: 'booking:cancelled', reference: booking.reference }); } catch { /* sockets off */ }
  }

  // Notify customer of status change
  if (booking.customer && !(cancelled && req.user.role === 'customer')) {
    await createNotification({
      recipientUser: booking.customer,
      title: cancelled ? `Booking ${booking.reference} cancelled` : `Booking ${booking.reference} Updated`,
      message: cancelled ? `${booking.serviceSnapshot?.name || 'Your booking'} was cancelled by the business. Reason: ${booking.cancellationReason}` : `${booking.serviceSnapshot?.name || 'Your booking'}: ${fulfillmentOf(fulfillmentTypeOf(booking)).labels[booking.status] || booking.status}.`,
      type: 'status_change',
      referenceId: booking.reference,
      link: '/customer/bookings',
      io,
    });
  }

  broadcastBooking(populatedBooking, 'booking:updated');
  return res.json({ booking: populatedBooking });
};

exports.nextStatus = nextStatus;
exports.normalizeStatus = normalizeStatus;
exports.accessFilter = accessFilter;
