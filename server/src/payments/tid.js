// Transaction ID (TID) rules for Raast / JazzCash / Easypaisa / bank payments.
// Used by the customer's "I've paid" form and by the Super Admin's approval, so a
// made-up or reused TID can never mark a booking as paid.
// The admin and client apps keep a copy of tidProblem() to show the same errors while typing.

const TID_MIN = 6;
const TID_MAX = 35;

/** Trim, drop spaces (some apps print "1234 5678 90") and upper-case. */
function normalizeTid(value) {
  return String(value ?? '').trim().replace(/\s+/g, '').toUpperCase();
}

function isSimpleSequence(text) {
  if (!/^\d+$/.test(text) || text.length < 3) return false;
  const steps = new Set();
  for (let i = 1; i < text.length; i += 1) steps.add((Number(text[i]) - Number(text[i - 1]) + 10) % 10);
  return steps.size === 1 && (steps.has(1) || steps.has(9)); // 123456..., 987654...
}

/** '' when the TID looks real, otherwise a short message saying what is wrong. */
function tidProblem(value) {
  const tid = normalizeTid(value);
  if (!tid) return 'Enter the transaction ID (TID) from the bank or wallet app';
  if (tid.length < TID_MIN || tid.length > TID_MAX) return `A TID is ${TID_MIN} to ${TID_MAX} characters long`;
  if (!/^[A-Z0-9]+(-[A-Z0-9]+)*$/.test(tid)) return 'A TID can only have letters, numbers and single dashes';
  if (tid.replace(/\D/g, '').length < 4) return 'A TID has at least 4 numbers in it. Copy it exactly from the bank or wallet app';
  const plain = tid.replace(/-/g, '');
  if (/^(.)\1+$/.test(plain)) return 'This does not look like a real TID (every character is the same)';
  if (isSimpleSequence(plain)) return 'This does not look like a real TID (a simple number sequence)';
  return '';
}

/**
 * Where else this TID is already used: a ledger entry (money already counted) or
 * another booking's bank alert / customer proof. Returns that booking's reference,
 * or null when the TID is free. Rejected proofs do not count (the customer was told
 * the payment was not found, so the TID was never accepted).
 */
async function tidUsedElsewhere(value, bookingId) {
  const tid = normalizeTid(value);
  if (!tid) return null;
  const PaymentLedger = require('../models/PaymentLedger');
  const Booking = require('../models/Booking');
  const ledger = await PaymentLedger.findOne({ tid }).select('booking bookingReference').lean();
  if (ledger && String(ledger.booking) !== String(bookingId)) return ledger.bookingReference || 'another booking';
  const other = await Booking.findOne({
    _id: { $ne: bookingId },
    $or: [
      { 'raast.tid': tid },
      { 'raast.proof.tid': tid, 'raast.state': { $ne: 'REJECTED' } },
    ],
  }).select('reference').lean();
  return other ? (other.reference || 'another booking') : null;
}

module.exports = { TID_MIN, TID_MAX, normalizeTid, tidProblem, tidUsedElsewhere, isSimpleSequence };
