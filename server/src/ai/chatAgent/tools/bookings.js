const { z } = require('zod');
const Booking = require('../../../models/Booking');
const { fulfillmentOf } = require('../../../config/fulfillment');

const label = (booking) => fulfillmentOf(booking.fulfillment?.type || 'onsite').labels?.[booking.status] || booking.status;
// Where the customer's Raast prepayment stands, in words the assistant can repeat.
// It never includes bank details: the customer pays from the booking page.
const PAYMENT_WORDS = {
  PENDING_PAYMENT: 'Not paid yet. The customer pays by free Raast transfer from the booking page in the Dastak app (QR code and exact amount shown there). The business starts after the payment is confirmed.',
  AWAITING_VERIFICATION: 'The payment is being checked by Dastak right now. Usually confirmed within a few minutes.',
  NEEDS_MANUAL_REVIEW: 'A person from the Dastak team is checking the payment. Usually a few minutes.',
  SERVICE_DELIVERED: 'Paid and confirmed.',
  EXPIRED: 'Not paid in time. The customer can get a new payment code on the booking page.',
  REJECTED: 'The payment could not be confirmed. The customer can get a new payment code on the booking page, or ask for a person.',
};
function payment(booking) {
  const r = booking.raast;
  if (!r?.state || r.state === 'EXEMPT') return undefined;
  return {
    state: r.state,
    meaning: PAYMENT_WORDS[r.state] || r.state,
    amountToSendPKR: ['PENDING_PAYMENT', 'EXPIRED'].includes(r.state) ? r.payableAmount : undefined,
    payBefore: r.state === 'PENDING_PAYMENT' ? r.expiresAt : undefined,
  };
}
const scope = (ctx) => ({ company: ctx.company._id, customer: ctx.customerId }); // always both: this customer, this business

const getMyBookings = {
  name: 'get_my_bookings',
  description: 'The current customer\'s own bookings/orders with this business (reference, item, status, scheduled time).',
  input: z.object({ status: z.string().trim().max(40).optional() }),
  parameters: { type: 'object', properties: { status: { type: 'string', description: 'Optional status filter, e.g. Pending or Completed' } } },
  enabled: (ctx) => Boolean(ctx.customerId) && ctx.company.aiSettings?.permissions?.shareBookingStatus !== false,
  async handler(ctx, input) {
    const filter = { ...scope(ctx), 'serviceSnapshot.name': { $ne: 'General company inquiry' } };
    if (input.status) filter.status = new RegExp(`^${input.status.replace(/[^a-z ]/gi, '')}$`, 'i');
    const rows = await Booking.find(filter).select('reference serviceSnapshot status fulfillment scheduledAt quantity raast.state raast.payableAmount raast.expiresAt').sort({ createdAt: -1 }).limit(10).lean();
    return {
      bookings: rows.map((row) => ({ reference: row.reference, item: row.serviceSnapshot?.name, status: label(row), scheduledAt: row.scheduledAt, payment: payment(row) })),
      note: rows.length ? undefined : 'This customer has no bookings with this business.',
    };
  },
};

const getBookingStatus = {
  name: 'get_booking_status',
  description: 'Status and progress of one of the customer\'s bookings with this business. Without a reference, uses the booking this chat belongs to (or the latest one).',
  input: z.object({ reference: z.string().trim().max(40).optional() }),
  parameters: { type: 'object', properties: { reference: { type: 'string', description: 'Booking reference such as DST-1234' } } },
  enabled: (ctx) => Boolean(ctx.customerId) && ctx.company.aiSettings?.permissions?.shareBookingStatus !== false,
  async handler(ctx, input) {
    const filter = scope(ctx);
    let booking = null;
    if (input.reference) booking = await Booking.findOne({ ...filter, reference: input.reference.toUpperCase() }).populate('technician', 'name').lean();
    else {
      booking = await Booking.findOne({ ...filter, _id: ctx.booking._id, 'serviceSnapshot.name': { $ne: 'General company inquiry' } }).populate('technician', 'name').lean()
        || await Booking.findOne({ ...filter, 'serviceSnapshot.name': { $ne: 'General company inquiry' } }).sort({ createdAt: -1 }).populate('technician', 'name').lean();
    }
    if (!booking) return { found: false, note: 'No booking with that reference for this customer at this business.' };
    ctx.sources.push({ type: 'booking', id: String(booking._id), title: booking.reference });
    return {
      found: true,
      reference: booking.reference,
      item: booking.serviceSnapshot?.name,
      status: label(booking),
      fulfillment: fulfillmentOf(booking.fulfillment?.type || 'onsite').label,
      scheduledAt: booking.scheduledAt,
      staffFirstName: booking.technician?.name ? booking.technician.name.split(' ')[0] : undefined,
      payment: payment(booking),
      etaMinutes: booking.tracking?.etaMinutes && ['En Route'].includes(booking.status) ? booking.tracking.etaMinutes : undefined,
      timeline: (booking.statusHistory || []).slice(-5).map((entry) => ({ status: fulfillmentOf(booking.fulfillment?.type || 'onsite').labels?.[entry.status] || entry.status, at: entry.at })),
    };
  },
};

module.exports = { getMyBookings, getBookingStatus };
