// Read tools and action proposals for the staff Copilot. Every query is
// scoped to ctx.companyId (from the signed-in company), never to model input.
const { z } = require('zod');
const mongoose = require('mongoose');
const Booking = require('../../models/Booking');
const Technician = require('../../models/Technician');
const Inventory = require('../../models/Inventory');
const Payment = require('../../models/Payment');
const Review = require('../../models/Review');
const ChatMessage = require('../../models/ChatMessage');
const AiConversationState = require('../../models/AiConversationState');
const { rankTechniciansForBooking } = require('../../services/dispatchEngine');

const ACTIVE = ['Assigned', 'En Route', 'Arrived', 'In Progress'];
const OPEN_STATUSES = ['Pending', 'Assigned', 'En Route', 'Arrived', 'In Progress'];
const STATUSES = ['Pending', 'Assigned', 'En Route', 'Arrived', 'In Progress', 'Completed', 'Paid', 'Cancelled'];
const sinceHours = (hours) => new Date(Date.now() - hours * 3600 * 1000);

const getKpis = {
  name: 'get_kpis',
  description: 'Revenue (PKR, recorded payments), bookings created in the period by status, average rating and low-stock count; plus openNow: all open bookings right now whatever their age (Pending = waiting for staff), the same numbers as the dashboard.',
  input: z.object({ days: z.number().int().min(1).max(365).default(1) }),
  parameters: { type: 'object', properties: { days: { type: 'integer', description: 'Look-back window in days (1 = today)' } } },
  async handler(ctx, { days }) {
    const since = sinceHours(days * 24);
    const id = ctx.companyId;
    const [revenue, byStatus, rating, lowStock, open] = await Promise.all([
      Payment.aggregate([{ $match: { company: id, status: 'recorded', recordedAt: { $gte: since } } }, { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }]),
      Booking.aggregate([{ $match: { company: id, createdAt: { $gte: since }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      Review.aggregate([{ $match: { company: id, createdAt: { $gte: since } } }, { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } }]),
      Inventory.countDocuments({ company: id, $expr: { $lte: ['$quantity', '$reorderLevel'] } }),
      Booking.aggregate([{ $match: { company: id, status: { $in: OPEN_STATUSES }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    ]);
    return {
      days,
      revenuePKR: revenue[0]?.total || 0,
      paymentsRecorded: revenue[0]?.count || 0,
      bookingsByStatus: Object.fromEntries(byStatus.map((row) => [row._id, row.count])),
      reviews: rating[0] ? { count: rating[0].count, averageRating: Number(rating[0].avg.toFixed(2)) } : { count: 0 },
      lowStockItems: lowStock,
      openNow: Object.fromEntries(open.map((row) => [row._id, row.count])),
    };
  },
};

const listBookings = {
  name: 'list_bookings',
  description: 'Bookings/orders of this business, newest first. With a status and no lastHours, every booking in that status is included whatever its age (use this for "waiting for staff" = Pending). Without a status, the last 7 days unless lastHours is given.',
  input: z.object({ status: z.enum(STATUSES).optional(), lastHours: z.number().int().min(1).max(24 * 365).optional(), limit: z.number().int().min(1).default(10).transform((value) => Math.min(value, 25)) }),
  parameters: { type: 'object', properties: { status: { type: 'string', enum: STATUSES }, lastHours: { type: 'integer' }, limit: { type: 'integer' } } },
  async handler(ctx, input) {
    const filter = { company: ctx.companyId, 'serviceSnapshot.name': { $ne: 'General company inquiry' } };
    if (input.lastHours || !input.status) filter.createdAt = { $gte: sinceHours(input.lastHours || 24 * 7) };
    if (input.status) filter.status = input.status;
    const [rows, total] = await Promise.all([
      Booking.find(filter).populate('technician', 'name').sort({ createdAt: -1 }).limit(input.limit).lean(),
      Booking.countDocuments(filter),
    ]);
    return { totalMatching: total, bookings: rows.map((row) => ({ reference: row.reference, customer: row.customerName, item: row.serviceSnapshot?.name, status: row.status, totalPKR: row.pricing?.finalTotal, staff: row.technician?.name || null, scheduledAt: row.scheduledAt, createdAt: row.createdAt })) };
  },
};

const getStaffWorkload = {
  name: 'get_staff_workload',
  description: 'Each staff member with active jobs, capacity, status and rating.',
  input: z.object({}).passthrough(),
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const [technicians, active] = await Promise.all([
      Technician.find({ company: ctx.companyId }).select('name role status rating workloadCapacity skills').lean(),
      Booking.aggregate([{ $match: { company: ctx.companyId, status: { $in: ACTIVE } } }, { $group: { _id: '$technician', count: { $sum: 1 } } }]),
    ]);
    const counts = Object.fromEntries(active.map((row) => [String(row._id), row.count]));
    return {
      staff: technicians.map((tech) => {
        const jobs = counts[String(tech._id)] || 0;
        const capacity = tech.workloadCapacity || 5;
        return { name: tech.name, role: tech.role, status: tech.status, activeJobs: jobs, capacity, loadPercent: Math.round((jobs / capacity) * 100), rating: tech.rating };
      }).sort((a, b) => b.loadPercent - a.loadPercent),
    };
  },
};

const getLowStock = {
  name: 'get_low_stock',
  description: 'Stock items at or below their reorder level.',
  input: z.object({}).passthrough(),
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const rows = await Inventory.find({ company: ctx.companyId, $expr: { $lte: ['$quantity', '$reorderLevel'] } }).select('name sku quantity reorderLevel unit').sort({ quantity: 1 }).limit(25).lean();
    return { items: rows.map((row) => ({ name: row.name, sku: row.sku, quantity: row.quantity, reorderLevel: row.reorderLevel, unit: row.unit })) };
  },
};

const getReviews = {
  name: 'get_reviews',
  description: 'Recent customer reviews, optionally only low ratings or only ones without a reply.',
  input: z.object({ maxRating: z.number().int().min(1).max(5).default(5), unrepliedOnly: z.boolean().default(false), limit: z.number().int().min(1).max(20).default(8) }),
  parameters: { type: 'object', properties: { maxRating: { type: 'integer' }, unrepliedOnly: { type: 'boolean' }, limit: { type: 'integer' } } },
  async handler(ctx, input) {
    const filter = { company: ctx.companyId, rating: { $lte: input.maxRating } };
    if (input.unrepliedOnly) filter['reply.text'] = { $in: [null, ''] };
    const rows = await Review.find(filter).populate('customer', 'name').sort({ createdAt: -1 }).limit(input.limit).lean();
    return { reviews: rows.map((row) => ({ id: String(row._id), customer: row.customer?.name?.split(' ')[0] || 'Customer', rating: row.rating, comment: row.comment, replied: Boolean(row.reply?.text), createdAt: row.createdAt })) };
  },
};

const getWaitingCustomers = {
  name: 'get_waiting_customers',
  description: 'Chats where the customer is waiting for a reply (unread customer messages), longest wait first, plus chats the AI handed to the team.',
  input: z.object({}).passthrough(),
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const [waiting, handoffs] = await Promise.all([
      ChatMessage.aggregate([
        { $match: { company: ctx.companyId, senderRole: 'customer', readAt: null } },
        { $group: { _id: '$booking', since: { $min: '$createdAt' }, count: { $sum: 1 } } },
        { $sort: { since: 1 } }, { $limit: 15 },
        { $lookup: { from: 'bookings', localField: '_id', foreignField: '_id', as: 'booking' } },
      ]),
      AiConversationState.find({ company: ctx.companyId, mode: 'handoff_pending' }).populate('booking', 'reference customerName').limit(15).lean(),
    ]);
    return {
      waiting: waiting.map((row) => ({ reference: row.booking[0]?.reference, customer: row.booking[0]?.customerName, unread: row.count, waitingMinutes: Math.round((Date.now() - new Date(row.since)) / 60000) })),
      handoffs: handoffs.map((state) => ({ reference: state.booking?.reference, customer: state.booking?.customerName, reason: state.handoff?.reason, since: state.handoff?.at })),
    };
  },
};

async function bookingByRef(ctx, reference) {
  return Booking.findOne({ company: ctx.companyId, reference: String(reference || '').toUpperCase() });
}

/** Bookings an action may change: never a chat inquiry, and only one the user named if they named any. */
async function actionableBooking(ctx, reference) {
  const booking = await bookingByRef(ctx, reference);
  if (!booking) return { error: 'Booking not found' };
  if (booking.serviceSnapshot?.name === 'General company inquiry') return { error: `${booking.reference} is a chat conversation, not a booking` };
  const named = String(ctx.prompt || '').toUpperCase().match(/\bDST-[A-Z0-9-]+\b/g) || [];
  if (named.length && !named.includes(booking.reference)) return { error: `The user asked about ${named.join(', ')}, not ${booking.reference}` };
  return { booking };
}

const rankStaff = {
  name: 'rank_staff_for_booking',
  description: 'Smart Dispatch ranking of staff for a booking (skills, distance, workload, rating). Without a reference uses the oldest pending booking.',
  input: z.object({ reference: z.string().trim().max(40).optional() }),
  parameters: { type: 'object', properties: { reference: { type: 'string' } } },
  async handler(ctx, { reference }) {
    const booking = reference ? await bookingByRef(ctx, reference) : await Booking.findOne({ company: ctx.companyId, status: 'Pending', 'serviceSnapshot.name': { $ne: 'General company inquiry' } }).sort({ createdAt: 1 });
    if (!booking) return { found: false };
    const ranked = (await rankTechniciansForBooking(booking._id, ctx.companyId)).slice(0, 3);
    return { booking: { reference: booking.reference, item: booking.serviceSnapshot?.name, status: booking.status }, candidates: ranked.map((row) => ({ name: row.name, score: row.overallScore, etaMinutes: row.etaMinutes, explanation: row.explanation })) };
  },
};

// ---- proposals: the staff member confirms in the UI; nothing changes here.
const proposeAssignment = {
  name: 'propose_assignment',
  description: 'Propose assigning a staff member to a booking. The user confirms with a button; you do not assign anything yourself.',
  input: z.object({ reference: z.string().trim().min(3).max(40), staffName: z.string().trim().max(120).optional() }),
  parameters: { type: 'object', properties: { reference: { type: 'string' }, staffName: { type: 'string', description: 'Leave empty to use the top Smart Dispatch candidate' } }, required: ['reference'] },
  async handler(ctx, input) {
    const { booking, error } = await actionableBooking(ctx, input.reference);
    if (!booking) return { ok: false, note: error };
    let technician;
    if (input.staffName) {
      const first = input.staffName.split(' ')[0].replace(/[^\p{L}]/gu, '');
      technician = await Technician.findOne({ company: ctx.companyId, name: new RegExp(first, 'i') }).lean();
    } else {
      const ranked = await rankTechniciansForBooking(booking._id, ctx.companyId);
      technician = ranked[0] ? await Technician.findOne({ company: ctx.companyId, _id: ranked[0].technicianId || ranked[0]._id }).lean() : null;
    }
    if (!technician) return { ok: false, note: 'No matching staff member' };
    ctx.proposals.push({ actionRequired: true, actionType: 'CONFIRM_ASSIGNMENT', bookingId: String(booking._id), bookingReference: booking.reference, technicianId: String(technician._id), technicianName: technician.name });
    return { ok: true, proposed: `Assign ${technician.name} to ${booking.reference}`, note: 'A confirm button is shown to the user.' };
  },
};

const proposeStatus = {
  name: 'propose_status_update',
  description: 'Propose changing a booking\'s status. The user confirms with a button.',
  input: z.object({ reference: z.string().trim().min(3).max(40), status: z.enum(STATUSES) }),
  parameters: { type: 'object', properties: { reference: { type: 'string' }, status: { type: 'string', enum: STATUSES } }, required: ['reference', 'status'] },
  async handler(ctx, input) {
    const { booking, error } = await actionableBooking(ctx, input.reference);
    if (!booking) return { ok: false, note: error };
    ctx.proposals.push({ actionRequired: true, actionType: 'UPDATE_STATUS', bookingId: String(booking._id), bookingReference: booking.reference, status: input.status, currentStatus: booking.status });
    return { ok: true, proposed: `Change ${booking.reference} from ${booking.status} to ${input.status}` };
  },
};

const proposeReviewReply = {
  name: 'propose_review_reply',
  description: 'Draft a public reply to a customer review (id from get_reviews). The user edits and confirms it. Be polite; never admit liability for low ratings, invite the customer to talk instead.',
  input: z.object({ reviewId: z.string().refine((value) => mongoose.isValidObjectId(value), 'invalid id'), reply: z.string().trim().min(5).max(800) }),
  parameters: { type: 'object', properties: { reviewId: { type: 'string' }, reply: { type: 'string' } }, required: ['reviewId', 'reply'] },
  async handler(ctx, input) {
    const review = await Review.findOne({ _id: input.reviewId, company: ctx.companyId }).lean();
    if (!review) return { ok: false, note: 'Review not found' };
    ctx.proposals.push({ actionRequired: true, actionType: 'REPLY_REVIEW', reviewId: input.reviewId, rating: review.rating, comment: review.comment, reply: input.reply });
    return { ok: true, note: 'Draft shown to the user for approval.' };
  },
};

const getForecast = {
  name: 'get_forecast',
  description: 'Predictions for the next 7 days: expected bookings per service, what stock to reorder and by when, bookings at risk of cancellation or no-show, what customers praise or complain about in reviews, and how prices compare with similar businesses in the same city (advice only).',
  input: z.object({}).passthrough(),
  parameters: { type: 'object', properties: {} },
  async handler(ctx) {
    const Company = require('../../models/Company');
    const company = await Company.findById(ctx.companyId).select('aiSettings city').lean();
    const insights = await require('../../controllers/insightsController').companyInsights({ ...company, _id: ctx.companyId });
    return {
      demandNext7Days: insights.demand.map((row) => ({ service: row.service, expected: row.expectedNext7Days, lastWeek: row.lastWeek, trend: row.trend })),
      reorder: insights.reorder.map((row) => ({ item: row.name, inStock: row.inStock, reorderQuantity: row.reorderQuantity, orderBy: row.orderBy, why: row.reason })),
      atRisk: insights.atRisk.map((row) => ({ reference: row.reference, service: row.service, scheduledAt: row.scheduledAt, risk: row.level, why: row.reasons })),
      reviewThemes: insights.themes.slice(0, 5),
      pricing: (insights.pricing || []).filter((row) => row.position !== 'unknown').slice(0, 8).map((row) => ({ service: row.service, price: row.price, usualRange: [row.low, row.high], position: row.position, hint: row.hint })),
      note: 'Forecasts are estimates from recent history. Pricing hints are advice: never change a price without the owner.',
    };
  },
};

const COPILOT_TOOLS = [getForecast, getKpis, listBookings, getStaffWorkload, getLowStock, getReviews, getWaitingCustomers, rankStaff, proposeAssignment, proposeStatus, proposeReviewReply];

module.exports = { COPILOT_TOOLS, STATUSES };
