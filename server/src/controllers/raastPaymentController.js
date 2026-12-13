// HTTP side of the free Raast payment flow (logic lives in src/payments/service.js).
const crypto = require('crypto');
const mongoose = require('mongoose');
const Booking = require('../models/Booking');
const PaymentLedger = require('../models/PaymentLedger');
const PaymentTranscript = require('../models/PaymentTranscript');
const AuditEvent = require('../models/AuditEvent');
const payments = require('../payments/service');
const { validatePaymentProof } = require('../utils/uploads');
const { storeUpload } = require('../utils/storage');

const bad = (res, status, message) => res.status(status).json({ message });
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function ownBooking(req) {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  const filter = { _id: req.params.id };
  if (req.user.role === 'customer') filter.customer = req.user._id;
  else if (req.user.role === 'company') filter.company = req.user.company?._id || req.user.company;
  return Booking.findOne(filter);
}

/* ---------------------------------------------------------------- customer / business */

exports.getPayment = async (req, res) => {
  const booking = await ownBooking(req);
  if (!booking) return bad(res, 404, 'Booking not found');
  const view = await payments.paymentView(booking);
  // The business sees where the money stands, not the QR.
  if (req.user.role === 'company') { delete view.qrImageBase64; delete view.qrPayload; }
  return res.json({ payment: view });
};

exports.getStatus = async (req, res) => {
  const booking = await ownBooking(req);
  if (!booking) return bad(res, 404, 'Booking not found');
  const r = booking.raast || {};
  return res.json({ bookingId: String(booking._id), reference: booking.reference, state: r.state || null, paymentStatus: booking.paymentStatus, payableAmount: r.payableAmount ?? null, expiresAt: r.expiresAt || null, verifiedByType: r.verifiedByType || null });
};

exports.renew = async (req, res) => {
  const booking = await ownBooking(req);
  if (!booking) return bad(res, 404, 'Booking not found');
  if (!['EXPIRED', 'REJECTED'].includes(booking.raast?.state)) return bad(res, 409, 'This booking does not need a new payment code');
  if (booking.status === 'Cancelled') return bad(res, 409, 'This booking was cancelled');
  if (Number(booking.raast.attempts || 0) >= 10) return bad(res, 429, 'Too many payment attempts for this booking. Contact support.');
  await payments.openPayment(booking);
  return res.json({ payment: await payments.paymentView(booking) });
};

exports.submitProof = async (req, res) => {
  const booking = await ownBooking(req);
  if (!booking) return bad(res, 404, 'Booking not found');
  const tid = typeof req.body.tid === 'string' ? req.body.tid.trim() : '';
  if (tid && !/^[A-Za-z0-9-]{5,40}$/.test(tid)) return bad(res, 400, 'Transaction ID should be 5 to 40 letters or numbers');
  const screenshot = req.body.screenshot || req.body.screenshotUrl || '';
  if (!tid && !screenshot) return bad(res, 400, 'Add the transaction ID (TID) or a screenshot of the payment');
  const screenshotUrl = screenshot ? await storeUpload(validatePaymentProof(screenshot), 'payment-proofs') : null;
  const note = typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 300) : '';
  const result = await payments.submitProof(booking, { tid, screenshotUrl, note });
  return res.json({ payment: await payments.paymentView(result.booking), decision: result.decision });
};

/* ---------------------------------------------------------------- bank alert webhook */

function secretMatches(given, expected) {
  const left = Buffer.from(String(given || ''));
  const right = Buffer.from(String(expected || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

exports.transcriptWebhook = async (req, res) => {
  const secret = String(process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!secret || secret === 'replace_with_strong_secret') return bad(res, 503, 'Payment webhook is not configured (set PAYMENT_WEBHOOK_SECRET)');
  if (!secretMatches(req.get('x-webhook-secret'), secret)) return bad(res, 401, 'Invalid webhook secret');
  const rawTranscript = typeof req.body?.rawTranscript === 'string' ? req.body.rawTranscript.trim() : '';
  if (!rawTranscript || rawTranscript.length > 2000) return bad(res, 400, 'rawTranscript is required (up to 2000 characters)');
  const result = await payments.ingestTranscript({
    source: typeof req.body.source === 'string' ? req.body.source : 'UNKNOWN',
    sender: typeof req.body.sender === 'string' ? req.body.sender : '',
    rawTranscript,
    receivedAt: req.body.receivedAt,
  });
  return res.status(result.matched ? 200 : 202).json({
    matched: result.matched,
    transcriptId: String(result.transcript._id),
    bookingReference: result.booking?.reference || null,
    state: result.booking?.raast?.state || null,
    decision: result.decision || null,
  });
};

/* ---------------------------------------------------------------- Super Admin */

const queueFields = 'reference customerName customerEmail customerPhone serviceSnapshot pricing raast company paymentStatus createdAt';

exports.adminQueue = async (req, res) => {
  const [bookings, unmatched, open] = await Promise.all([
    Booking.find({ 'raast.state': { $in: ['AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW'] } })
      .select(queueFields).populate('company', 'name').populate('raast.transcript').sort({ 'raast.submittedAt': 1 }).limit(200).lean(),
    PaymentTranscript.find({ status: 'unmatched' }).sort({ createdAt: -1 }).limit(50).lean(),
    // Unpaid bookings an unmatched alert can be linked to (for example a rounded amount).
    Booking.find({ 'raast.state': { $in: ['PENDING_PAYMENT', 'EXPIRED'] }, status: { $ne: 'Cancelled' } })
      .select('reference customerName serviceSnapshot.name raast.state raast.payableAmount raast.expiresAt company').populate('company', 'name').sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  for (const booking of bookings) delete booking.raast?.qrPayload;
  return res.json({ bookings, unmatched, open, reviewSeconds: payments.settings().reviewSeconds });
};

async function audit(req, action, booking, reason) {
  await AuditEvent.create({ actor: req.user._id, action, targetType: 'Booking', targetId: booking, reason: String(reason || '').slice(0, 500), requestId: req.requestId }).catch(() => null);
}

exports.adminApprove = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.bookingId)) return bad(res, 400, 'Invalid booking id');
  const { receivedAmount, tid, channel } = req.body || {};
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  // A person approving must enter what they actually saw in the bank app.
  const amountText = String(receivedAmount ?? '').trim();
  if (!/^\d{1,8}(\.\d{1,2})?$/.test(amountText) || !(Number(amountText) > 0)) return bad(res, 400, 'Enter the amount received as a number, like 2713.20');
  const tidText = String(tid ?? '').trim();
  if (!tidText) return bad(res, 400, 'Enter the transaction ID (TID) from the bank alert or app');
  if (!/^[A-Za-z0-9-]{5,40}$/.test(tidText)) return bad(res, 400, 'The TID should be 5 to 40 letters or numbers');
  if (note.length > 500) return bad(res, 400, 'Keep the note under 500 characters');
  if (await require('../models/PaymentLedger').exists({ tid: tidText.toUpperCase() })) return bad(res, 409, `TID ${tidText.toUpperCase()} is already recorded for another payment`);
  const target = await Booking.findById(req.params.bookingId).select('raast').lean();
  if (!target?.raast?.state) return bad(res, 404, 'Booking not found');
  if (target.raast.state === 'SERVICE_DELIVERED') return bad(res, 409, 'This booking is already paid');
  // The customer's TID is only their claim. With a bank alert, the TID must be the
  // one in the alert; without one, the admin must confirm they found the money in
  // the account themselves (nothing on our side has checked it).
  const alertTid = target.raast.transcript ? String(target.raast.tid || '').toUpperCase() : '';
  if (alertTid && tidText.toUpperCase() !== alertTid) return bad(res, 409, `The TID does not match the bank alert (${alertTid}). Check it, or reject the payment`);
  if (!target.raast.transcript && req.body?.checkedInApp !== true) return bad(res, 400, 'No bank alert has arrived for this payment, so the TID is not verified. Find the payment in the bank or wallet app first, then tick the box to confirm');
  const amount = Number(amountText);
  const due = Number(target.raast.payableAmount ?? target.raast.baseAmount ?? 0);
  const base = Number(target.raast.baseAmount ?? due);
  if (amount + 0.009 < base) return bad(res, 409, `Rs. ${amount.toFixed(2)} is less than the booking price of Rs. ${base.toFixed(2)}. Reject it, or ask the customer to pay the rest`);
  if (amount > due * 2 + 1) return bad(res, 409, `Rs. ${amount.toFixed(2)} is far more than the Rs. ${due.toFixed(2)} due. Check the amount`);
  if (Math.abs(amount - due) > 0.009 && note.length < 5) return bad(res, 400, `The amount differs from the Rs. ${due.toFixed(2)} due. Add a note saying why you are approving it`);
  const result = await payments.adminApprove(req.params.bookingId, req.user, { receivedAmount: amount, tid: tidText, channel, note });
  if (!result.ok) {
    const messages = { not_found: 'Booking not found', bad_amount: 'Enter the amount you received', already_paid: 'This booking is already paid', not_open: 'This booking has no payment to approve', duplicate_tid: 'That TID is already in the ledger for another booking' };
    return bad(res, result.reason === 'not_found' ? 404 : 409, messages[result.reason] || 'Could not approve this payment');
  }
  await audit(req, 'payment.approve', result.booking._id, `${result.entry.entryId} ${result.entry.receivedAmount}${note ? `: ${note}` : ''}`);
  return res.json({ booking: result.booking, entry: result.entry });
};

exports.adminReject = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.bookingId)) return bad(res, 400, 'Invalid booking id');
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().replace(/\s+/g, ' ') : '';
  if (reason.length < 10 || !/\p{L}{3}/u.test(reason)) return bad(res, 400, 'Write a clear reason for the customer (at least 10 characters)');
  if (reason.length > 300) return bad(res, 400, 'Keep the reason under 300 characters');
  const result = await payments.adminReject(req.params.bookingId, req.user, reason);
  if (!result.ok) return bad(res, 409, 'This booking has no payment to reject');
  await audit(req, 'payment.reject', result.booking._id, reason);
  return res.json({ booking: result.booking });
};

/** Link an unmatched bank alert to a booking (for example a customer who sent a rounded amount). */
exports.adminAttachTranscript = async (req, res) => {
  const { bookingId } = req.body || {};
  if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(bookingId)) return bad(res, 400, 'Invalid id');
  const [transcript, booking] = await Promise.all([PaymentTranscript.findById(req.params.id), Booking.findById(bookingId)]);
  if (!transcript || !booking?.raast?.state) return bad(res, 404, 'Not found');
  if (transcript.status === 'matched') return bad(res, 409, 'This alert is already linked to a booking');
  if (!['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW', 'EXPIRED'].includes(booking.raast.state)) return bad(res, 409, 'That booking has no open payment');
  transcript.status = 'matched';
  transcript.booking = booking._id;
  await transcript.save();
  booking.raast.transcript = transcript._id;
  booking.raast.receivedAmount = transcript.amount;
  booking.raast.tid = transcript.tid;
  booking.raast.channel = transcript.channel;
  booking.raast.senderInfo = transcript.senderInfo;
  booking.raast.state = 'NEEDS_MANUAL_REVIEW';
  booking.raast.reviewReason = 'Bank alert linked by a Super Admin';
  await booking.save();
  try { require('../socket').broadcastPayment(booking, 'payment:needs-manual-review', { linkedBy: req.user.email }); } catch { /* sockets off */ }
  await audit(req, 'payment.attach_alert', booking._id, String(transcript._id));
  return res.json({ booking });
};

exports.adminLedger = async (req, res) => {
  const filter = {};
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  if (q) {
    const pattern = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ bookingReference: pattern }, { tid: pattern }, { customerName: pattern }, { companyName: pattern }, { entryId: pattern }];
  }
  if (['HUMAN_ADMIN', 'AI_AGENT'].includes(req.query.verifiedBy)) filter.verifiedByType = req.query.verifiedBy;
  const page = Math.max(1, Math.min(500, Number.parseInt(req.query.page, 10) || 1));
  const limit = 50;
  const [entries, total, totals] = await Promise.all([
    PaymentLedger.find(filter).select('-paymentReceivedTranscript').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    PaymentLedger.countDocuments(filter),
    PaymentLedger.aggregate([{ $match: filter }, { $group: { _id: '$verifiedByType', count: { $sum: 1 }, amount: { $sum: '$receivedAmount' } } }]),
  ]);
  return res.json({ entries, total, page, pages: Math.max(1, Math.ceil(total / limit)), totals });
};

exports.adminLedgerEntry = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return bad(res, 400, 'Invalid id');
  const entry = await PaymentLedger.findById(req.params.id).lean();
  if (!entry) return bad(res, 404, 'Ledger entry not found');
  return res.json({ entry });
};
