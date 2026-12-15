// Booking prepayment over free Raast / wallet transfers.
//
//   open      booking gets a unique paisa amount (base + 0.01..0.99) and a dynamic QR, 30-minute window
//   evidence  a bank alert arrives on the webhook and/or the customer submits a TID / screenshot
//   verify    the business the customer booked with is asked first; if nobody from it
//             is online, or nobody acts within HUMAN_REVIEW_TIMEOUT_SECONDS, the
//             rule-based AI verifier decides. The Super Admin only gets the receipt
//             (the permanent ledger row); it never approves or rejects.
//   fulfil    approved -> booking confirmed for the business + a permanent ledger row
//
// The AI verifier is deterministic on purpose (no model call): approving money
// must never depend on a language model's guess. Anything it cannot prove goes
// to NEEDS_MANUAL_REVIEW for a person.
const crypto = require('crypto');
const Booking = require('../models/Booking');
const Payment = require('../models/Payment');
const PaymentLedger = require('../models/PaymentLedger');
const PaymentTranscript = require('../models/PaymentTranscript');
const raast = require('./raast');
const logger = require('../utils/logger');

const ACTIVE = ['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW'];
const VERIFIABLE = ['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW', 'EXPIRED'];
const AI_VERIFIER_ID = 'ai-verifier-v1';
const AI_MIN_CONFIDENCE = 0.9;

const settings = (env = process.env) => ({
  windowMinutes: Math.min(Math.max(Number(env.PAYMENT_WINDOW_MINUTES) || 30, 5), 24 * 60),
  reviewSeconds: Math.min(Math.max(Number(env.HUMAN_REVIEW_TIMEOUT_SECONDS) || 120, 10), 24 * 3600),
  // Alerts can arrive a little after the window closes; still match them for this long.
  lateMinutes: 15,
});

const fallbackDetails = (env = process.env) => ({
  raastId: String(env.MERCHANT_RAAST_ID || '').trim() || 'Not set yet',
  iban: String(env.MERCHANT_IBAN || '').trim() || raast.p2pIban(env.STATIC_RAAST_QR_PAYLOAD) || 'Not set yet',
  accountTitle: String(env.MERCHANT_ACCOUNT_TITLE || '').trim() || 'Dastak',
});

const money = (value) => Math.round(Number(value) * 100) / 100;
const pkr = (value) => `Rs. ${Number(value || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function socket() { return require('../socket'); }
function notify(options) {
  const io = require('../realtime/emit').getIo?.() || null;
  return require('../controllers/notificationController').createNotification({ io, ...options }).catch(() => null);
}
function emit(booking, type, details) { try { socket().broadcastPayment(booking, type, details); } catch { /* sockets not started (tests, scripts) */ } }

/** Does this booking need Raast prepayment? (customer web bookings with a price; never the exempt account) */
function needsPrepayment(user, total) {
  return user?.role === 'customer' && !user.paymentExempt && Number(total) > 0;
}

/** Why the business cannot start this booking yet (null when it can). */
function paymentBlocks(booking) {
  const state = booking?.raast?.state;
  if (!state || state === 'SERVICE_DELIVERED' || state === 'EXEMPT') return null;
  return 'The customer has not paid for this booking yet. You can start once the payment is confirmed.';
}

/** A paisa offset not used by any other open payment with the same base, so a bank alert points at one booking. */
async function uniqueAmount(base, excludeId = null) {
  for (let bump = 0; bump < 5; bump += 1) {
    const whole = Math.floor(Number(base)) + bump;
    const taken = await Booking.find({
      'raast.state': { $in: ACTIVE },
      'raast.payableAmount': { $gte: whole + 0.01, $lte: whole + 0.99 },
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    }).distinct('raast.payableAmount');
    const used = new Set(taken.map((value) => Math.round(value * 100) % 100));
    const free = [];
    for (let paisa = 1; paisa <= 99; paisa += 1) if (!used.has(paisa)) free.push(paisa);
    if (free.length) return money(whole + free[crypto.randomInt(free.length)] / 100);
  }
  const error = new Error('Too many open payments for this amount right now. Try again in a few minutes.');
  error.status = 503;
  throw error;
}

/** Give a booking a fresh payable amount, QR and window (new booking, or renewing an expired / rejected one). */
async function openPayment(booking, env = process.env) {
  const base = money(booking.pricing?.finalTotal || 0);
  const payable = await uniqueAmount(base, booking._id);
  const { payload, demo } = raast.staticPayload(env);
  const now = Date.now();
  const expiresAt = new Date(now + settings(env).windowMinutes * 60_000);
  booking.paymentMethod = 'raast';
  booking.paymentStatus = 'pending';
  booking.raast = {
    state: 'PENDING_PAYMENT',
    baseAmount: base,
    payableAmount: payable,
    qrPayload: raast.dynamicPayload(payload, payable, { expiresAt }),
    demoQr: demo,
    expiresAt,
    attempts: Number(booking.raast?.attempts || 0) + 1,
  };
  await booking.save();
  emit(booking, 'payment:opened');
  return booking;
}

/** Customer-facing payment view (QR image built on request, never stored). */
async function paymentView(booking, env = process.env) {
  const r = booking.raast || {};
  if (!r.state) return { required: false };
  const view = {
    required: r.state !== 'EXEMPT',
    state: r.state,
    bookingId: String(booking._id),
    reference: booking.reference,
    baseAmount: r.baseAmount ?? null,
    payableAmount: r.payableAmount ?? null,
    expiresAt: r.expiresAt || null,
    demoQr: Boolean(r.demoQr),
    proofSubmitted: Boolean(r.proof?.submittedAt),
    verifiedByType: r.verifiedByType || null,
    rejectedReason: r.rejectedReason || null,
    fallbackDetails: fallbackDetails(env),
  };
  if (r.state === 'PENDING_PAYMENT' && r.qrPayload) {
    view.qrPayload = r.qrPayload;
    view.qrImageBase64 = await raast.qrImage(r.qrPayload);
  }
  return view;
}

/** Mark open payments past their window as EXPIRED. */
async function expireStale(now = new Date()) {
  const stale = await Booking.find({ 'raast.state': 'PENDING_PAYMENT', 'raast.expiresAt': { $lt: now } }).limit(200);
  for (const booking of stale) {
    booking.raast.state = 'EXPIRED';
    booking.paymentStatus = 'unpaid';
    await booking.save();
    emit(booking, 'payment:expired');
  }
  return stale.length;
}

/**
 * Bank / wallet alert from the SMS or email forwarder. Always stored; matched to
 * the open booking with exactly that amount, then sent for verification.
 */
async function ingestTranscript({ source, sender, rawTranscript, receivedAt }, env = process.env) {
  const parsed = raast.parseTranscript(rawTranscript);
  const at = receivedAt && !Number.isNaN(new Date(receivedAt).getTime()) ? new Date(receivedAt) : new Date();
  const record = await PaymentTranscript.create({
    source: String(source || 'UNKNOWN').slice(0, 60),
    sender: String(sender || '').slice(0, 60),
    rawTranscript: String(rawTranscript).slice(0, 2000),
    receivedAt: at,
    ...parsed,
  });
  let booking = null;
  if (parsed.isCredit && parsed.amount) {
    const lateFloor = new Date(Math.min(at.getTime(), Date.now()) - settings(env).lateMinutes * 60_000);
    booking = await Booking.findOne({
      'raast.payableAmount': parsed.amount,
      'raast.transcript': null,
      $or: [
        { 'raast.state': { $in: ['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW'] }, 'raast.expiresAt': { $gte: lateFloor } },
        { 'raast.state': { $in: ['AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW'] } },
        { 'raast.state': 'EXPIRED', 'raast.expiresAt': { $gte: lateFloor } },
      ],
    }).sort({ 'raast.expiresAt': -1 });
  }
  if (!booking) {
    try { socket().broadcastPlatform('payment-transcript'); } catch { /* no sockets */ }
    return { matched: false, transcript: record };
  }
  record.status = 'matched';
  record.booking = booking._id;
  await record.save();
  booking.raast.transcript = record._id;
  booking.raast.receivedAmount = parsed.amount;
  booking.raast.tid = parsed.tid;
  booking.raast.channel = parsed.channel;
  booking.raast.senderInfo = parsed.senderInfo;
  emit(booking, 'payment:alert-matched', { rawTranscript: record.rawTranscript });
  const result = await startVerification(booking, 'bank_alert', env);
  return { matched: true, transcript: record, booking: result.booking, decision: result.decision };
}

/** Customer says "I've paid": TID and/or screenshot. */
async function submitProof(booking, { tid, screenshotUrl, note }, env = process.env) {
  if (!['PENDING_PAYMENT', 'AWAITING_VERIFICATION', 'NEEDS_MANUAL_REVIEW', 'EXPIRED'].includes(booking.raast?.state)) {
    const error = new Error(booking.raast?.state === 'SERVICE_DELIVERED' ? 'This booking is already paid' : 'This booking has no open payment');
    error.status = 409;
    throw error;
  }
  booking.raast.proof = {
    tid: tid ? String(tid).toUpperCase() : null,
    screenshotUrl: screenshotUrl || null,
    note: note || '',
    submittedAt: new Date(),
  };
  emit(booking, 'payment:proof-submitted', { proofTid: booking.raast.proof.tid, hasScreenshot: Boolean(screenshotUrl) });
  return startVerification(booking, 'customer_proof', env);
}

/** People from this business with the workspace open (0 when sockets are off). */
async function companyOnline(booking) {
  const companyId = booking.company?._id || booking.company;
  try { return Number(await require('../realtime/presence').onlineCount(companyId)) || 0; } catch { return 0; }
}

/** Business first: tell its open workspace and wait; nobody online -> AI verifier now. */
async function startVerification(booking, trigger, env = process.env) {
  const online = await companyOnline(booking);
  booking.raast.state = 'AWAITING_VERIFICATION';
  booking.raast.submittedAt = new Date();
  booking.raast.verificationDeadlineAt = new Date(Date.now() + settings(env).reviewSeconds * 1000);
  booking.paymentStatus = 'pending';
  await booking.save();
  if (online > 0) {
    emit(booking, 'payment:needs-review', { trigger, deadline: booking.raast.verificationDeadlineAt, reviewers: online });
    await notify({ recipientCompany: booking.company?._id || booking.company, title: 'Payment to check', message: `${booking.customerName} says they paid ${pkr(booking.raast.payableAmount)} for ${booking.reference}. Check it and approve or reject.`, type: 'payment', referenceId: booking.reference, link: '/company/payments' });
    return { booking, decision: { waitingFor: 'COMPANY', reviewers: online } };
  }
  const decision = await aiVerify(booking);
  return { booking: decision.booking, decision: decision.result };
}

/**
 * Rule-based AI verifier. Rules: (1) the TID was never used before, (2) the bank
 * alert's amount equals the payable amount exactly, (3) the alert is a credit.
 * A screenshot or TID from the customer alone never approves a payment.
 */
async function evaluate(booking) {
  const r = booking.raast || {};
  const transcript = r.transcript ? await PaymentTranscript.findById(r.transcript).lean() : null;
  const reasons = [];
  let confidence = 0;
  if (!transcript) {
    return { approved: false, confidence: 0, extractedTid: r.proof?.tid || null, channel: null, senderInfo: null, reasoning: 'No bank or wallet alert has arrived for this amount yet, so the payment cannot be confirmed automatically.' };
  }
  const parsed = raast.parseTranscript(transcript.rawTranscript);
  const tid = parsed.tid || null;
  if (parsed.isCredit) { confidence += 0.35; reasons.push('alert is an incoming credit'); } else reasons.push('alert does not read as an incoming credit');
  if (parsed.amount !== null && money(parsed.amount) === money(r.payableAmount)) { confidence += 0.35; reasons.push(`amount ${pkr(parsed.amount)} matches exactly`); } else reasons.push(`amount ${parsed.amount === null ? 'not found' : pkr(parsed.amount)} does not match ${pkr(r.payableAmount)}`);
  let duplicate = false;
  if (tid) {
    duplicate = Boolean(await PaymentLedger.exists({ tid }));
    if (duplicate) reasons.push(`TID ${tid} was already used for another payment`); else { confidence += 0.2; reasons.push(`TID ${tid} is new`); }
  } else reasons.push('no TID in the alert');
  if (parsed.channel !== 'UNKNOWN') { confidence += 0.05; reasons.push(`channel ${parsed.channel}`); }
  if (r.proof?.tid && tid) {
    if (r.proof.tid === tid) { confidence += 0.05; reasons.push('customer TID matches the alert'); } else { confidence -= 0.5; reasons.push(`customer TID ${r.proof.tid} differs from the alert`); }
  }
  confidence = Math.max(0, Math.min(1, Math.round(confidence * 100) / 100));
  const rulesPass = parsed.isCredit && parsed.amount !== null && money(parsed.amount) === money(r.payableAmount) && Boolean(tid) && !duplicate;
  return {
    approved: rulesPass && confidence >= AI_MIN_CONFIDENCE,
    confidence,
    extractedTid: tid,
    channel: parsed.channel,
    senderInfo: parsed.senderInfo,
    reasoning: `${rulesPass ? 'Approved' : 'Not approved'}: ${reasons.join('; ')}.`,
  };
}

async function aiVerify(booking) {
  const result = await evaluate(booking);
  if (result.approved) {
    const done = await fulfil(booking._id, {
      verifiedByType: 'AI_AGENT', verifiedById: AI_VERIFIER_ID, confidence: result.confidence, reasoning: result.reasoning,
      receivedAmount: booking.raast.payableAmount, tid: result.extractedTid, channel: result.channel, senderInfo: result.senderInfo,
    });
    return { booking: done.booking, result: { ...result, fulfilled: done.ok, ledgerEntryId: done.entry?.entryId } };
  }
  booking.raast.state = 'NEEDS_MANUAL_REVIEW';
  booking.raast.aiConfidence = result.confidence;
  booking.raast.aiReasoning = result.reasoning;
  booking.raast.reviewReason = result.reasoning;
  await booking.save();
  emit(booking, 'payment:needs-manual-review', { aiReasoning: result.reasoning, aiConfidence: result.confidence });
  return { booking, result };
}

/** The business missed the deadline: the AI verifier takes over. */
async function escalateOverdue(now = new Date()) {
  const overdue = await Booking.find({ 'raast.state': 'AWAITING_VERIFICATION', 'raast.verificationDeadlineAt': { $lte: now } }).limit(100);
  for (const booking of overdue) {
    emit(booking, 'payment:escalated-to-ai');
    await aiVerify(booking).catch((error) => logger.warn({ err: error.message, booking: booking.reference }, 'AI payment verification failed'));
  }
  return overdue.length;
}

/**
 * Approve: confirm the booking for the business and write the permanent ledger
 * row. The state change is conditional, so two approvals of one booking (a person
 * and the AI at the same moment) cannot both succeed. If the ledger rejects the
 * row (a TID that was already used), the booking goes back to manual review.
 */
async function fulfil(bookingId, verdict) {
  const now = new Date();
  const booking = await Booking.findOneAndUpdate(
    { _id: bookingId, 'raast.state': { $in: VERIFIABLE } },
    { $set: {
      'raast.state': 'SERVICE_DELIVERED',
      'raast.verifiedByType': verdict.verifiedByType,
      'raast.verifiedById': verdict.verifiedById,
      'raast.aiConfidence': verdict.confidence ?? null,
      'raast.aiReasoning': verdict.reasoning || null,
      'raast.receivedAmount': money(verdict.receivedAmount),
      'raast.tid': verdict.tid || null,
      'raast.channel': verdict.channel || 'UNKNOWN',
      'raast.senderInfo': verdict.senderInfo || null,
      'raast.serviceDeliveredAt': now,
      paymentStatus: 'paid',
    } },
    // No statusHistory entry here: the job status does not change (it is still
    // Pending), so a second "Requested" row on the customer's timeline was noise.
    // The payment itself is recorded on booking.raast and in the ledger.
    { new: true },
  ).populate('company', 'name');
  if (!booking) {
    const current = await Booking.findById(bookingId);
    return { ok: false, booking: current, reason: current?.raast?.state === 'SERVICE_DELIVERED' ? 'already_paid' : 'not_open' };
  }
  const transcript = booking.raast.transcript ? await PaymentTranscript.findById(booking.raast.transcript).lean() : null;
  const proofNotes = booking.raast.proof?.submittedAt
    ? `\n\n--- Customer proof (${booking.raast.proof.submittedAt.toISOString()}) ---\nTID: ${booking.raast.proof.tid || 'not given'}${booking.raast.proof.note ? `\nNote: ${booking.raast.proof.note}` : ''}${booking.raast.proof.screenshotUrl ? '\nScreenshot attached.' : ''}`
    : '';
  const share = await require('./payouts').shareFor(booking.raast.baseAmount);
  let entry;
  try {
    entry = await PaymentLedger.create({
      ...share,
      entryId: `LGR-${now.toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`,
      booking: booking._id,
      bookingReference: booking.reference,
      company: booking.company._id,
      companyName: booking.company.name,
      customer: booking.customer,
      customerName: booking.customerName,
      customerContact: [booking.customerPhone, booking.customerEmail].filter(Boolean).join(' · '),
      serviceName: booking.serviceSnapshot.name,
      baseAmount: booking.raast.baseAmount,
      payableAmount: booking.raast.payableAmount,
      receivedAmount: money(verdict.receivedAmount),
      paymentChannel: ['RAAST', 'JAZZCASH', 'EASYPAISA', 'BANK_IBFT'].includes(verdict.channel) ? verdict.channel : 'UNKNOWN',
      tid: verdict.tid ? String(verdict.tid).toUpperCase() : null,
      senderAccountInfo: verdict.senderInfo || null,
      paymentReceivedTranscript: `${transcript?.rawTranscript || '(No bank alert: verified by the business from the customer proof.)'}${verdict.adminNote ? `\n\n--- Business note ---\n${verdict.adminNote}` : ''}${proofNotes}`,
      userProofUrl: booking.raast.proof?.screenshotUrl || null,
      userProofTid: booking.raast.proof?.tid || null,
      verifiedByType: verdict.verifiedByType,
      verifiedBy: verdict.verifiedByType === 'AI_AGENT' ? 'AI_AGENT (Auto-Fallback)' : `COMPANY (${booking.company.name} · ${verdict.adminEmail || verdict.verifiedById})`,
      aiConfidenceScore: verdict.verifiedByType === 'AI_AGENT' ? verdict.confidence : null,
      aiReasoning: verdict.verifiedByType === 'AI_AGENT' ? verdict.reasoning : null,
      serviceStatus: 'DELIVERED: booking confirmed and released to the business',
      verifiedAt: now,
    });
  } catch (error) {
    const duplicateTid = error.code === 11000 && /tid/.test(String(error.message));
    await Booking.updateOne({ _id: booking._id }, { $set: {
      'raast.state': 'NEEDS_MANUAL_REVIEW', paymentStatus: 'pending',
      'raast.reviewReason': duplicateTid ? `TID ${verdict.tid} is already in the ledger for another booking` : `Could not write the ledger: ${error.message}`,
    } });
    const reverted = await Booking.findById(booking._id);
    emit(reverted, 'payment:needs-manual-review', { reviewReason: reverted.raast.reviewReason });
    return { ok: false, booking: reverted, reason: duplicateTid ? 'duplicate_tid' : 'ledger_failed' };
  }

  // Fulfilment hook: payment record, invoice, notifications, live updates.
  await Payment.findOneAndUpdate(
    { booking: booking._id },
    { $set: { amount: money(verdict.receivedAmount), method: 'raast', provider: 'raast', status: 'recorded', recordedAt: now, providerPaymentIntentId: entry.tid || '' },
      $setOnInsert: { reference: `PAY-${crypto.randomInt(100000, 999999)}`, customer: booking.customer, company: booking.company._id } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  ).catch((error) => logger.warn({ err: error.message }, 'payment record failed'));
  if (booking.customer) await notify({ recipientUser: booking.customer, title: 'Payment confirmed', message: `We received ${pkr(verdict.receivedAmount)} for ${booking.reference}. ${booking.company.name} can now start your booking.`, type: 'payment', referenceId: booking.reference, link: '/customer/bookings' });
  await notify({ recipientCompany: booking.company._id, title: 'Booking paid', message: `${booking.reference} from ${booking.customerName} is paid (${pkr(verdict.receivedAmount)}). You can assign it now.`, type: 'payment', referenceId: booking.reference, link: '/company/bookings' });
  emit(booking, 'payment:approved', { ledgerEntryId: entry.entryId, verifiedBy: entry.verifiedBy, rawTranscript: transcript?.rawTranscript || null });
  try { socket().broadcastBooking(booking, 'booking:updated'); } catch { /* no sockets */ }
  return { ok: true, booking, entry };
}

/** The business approves its own booking's payment (with the amount / TID it checked). */
async function companyApprove(bookingId, companyId, member, { receivedAmount, tid, channel, note } = {}) {
  const booking = await Booking.findOne({ _id: bookingId, company: companyId });
  if (!booking || !booking.raast?.state) return { ok: false, reason: 'not_found' };
  const amount = receivedAmount !== undefined && receivedAmount !== '' ? money(receivedAmount) : money(booking.raast.receivedAmount ?? booking.raast.payableAmount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: 'bad_amount' };
  return fulfil(booking._id, {
    verifiedByType: 'COMPANY', verifiedById: String(member._id), adminEmail: member.email,
    receivedAmount: amount,
    tid: (tid && String(tid).trim()) || booking.raast.tid || booking.raast.proof?.tid || null,
    channel: channel || booking.raast.channel || 'UNKNOWN',
    senderInfo: booking.raast.senderInfo || null,
    adminNote: note ? String(note).slice(0, 500) : '',
  });
}

async function companyReject(bookingId, companyId, member, reason) {
  const booking = await Booking.findOneAndUpdate(
    { _id: bookingId, company: companyId, 'raast.state': { $in: VERIFIABLE } },
    { $set: { 'raast.state': 'REJECTED', 'raast.rejectedReason': String(reason || 'Payment could not be confirmed').slice(0, 300), paymentStatus: 'failed', 'raast.verifiedById': String(member._id) } },
    { new: true },
  );
  if (!booking) return { ok: false };
  if (booking.customer) await notify({ recipientUser: booking.customer, title: 'Payment not confirmed', message: `${booking.reference}: ${booking.raast.rejectedReason}. You can pay again from your booking.`, type: 'payment', referenceId: booking.reference, link: '/customer/bookings' });
  emit(booking, 'payment:rejected');
  return { ok: true, booking };
}

/** Background loop: expire unpaid windows, hand overdue human reviews to the AI verifier. */
let timer = null;
function startPaymentSweeper(intervalMs = 15_000) {
  if (timer) return;
  timer = setInterval(() => {
    expireStale().catch((error) => logger.warn({ err: error.message }, 'payment expiry sweep failed'));
    escalateOverdue().catch((error) => logger.warn({ err: error.message }, 'payment escalation sweep failed'));
  }, intervalMs);
  timer.unref?.();
}

module.exports = {
  paymentBlocks, ACTIVE, AI_VERIFIER_ID, AI_MIN_CONFIDENCE, settings, fallbackDetails, needsPrepayment, uniqueAmount, openPayment, paymentView,
  expireStale, ingestTranscript, submitProof, startVerification, evaluate, aiVerify, escalateOverdue, fulfil, companyApprove, companyReject, companyOnline, startPaymentSweeper,
};
