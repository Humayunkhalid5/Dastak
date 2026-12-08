// Business payouts: customers pay Dastak (one Raast account); Dastak pays each
// business its share by hand (Easypaisa, JazzCash or bank) and records it here.
//
//   earned  = sum of the business share of every verified payment (payment ledger)
//   paid    = sum of recorded payouts (payout ledger, reversals are negative)
//   due     = earned - paid
//
// The commission is a platform setting (0% until the Super Admin sets it) and is
// fixed on each payment when it is verified, so changing it never rewrites history.
const crypto = require('crypto');
const mongoose = require('mongoose');
const PlatformSetting = require('../models/PlatformSetting');
const PaymentLedger = require('../models/PaymentLedger');
const PayoutLedger = require('../models/PayoutLedger');
const Company = require('../models/Company');

const money = (value) => Math.round(Number(value || 0) * 100) / 100;
const METHODS = ['easypaisa', 'jazzcash', 'bank', 'raast', 'cash', 'other'];

async function getCommissionPercent() {
  const doc = await PlatformSetting.findOne({ key: 'payouts' }).lean();
  const value = Number(doc?.value?.commissionPercent);
  return Number.isFinite(value) && value >= 0 && value <= 50 ? value : 0;
}

async function setCommissionPercent(percent, userId) {
  const value = Number(percent);
  if (!Number.isFinite(value) || value < 0 || value > 50) {
    const error = new Error('Commission must be between 0 and 50 percent');
    error.status = 400;
    throw error;
  }
  const rounded = Math.round(value * 100) / 100;
  await PlatformSetting.findOneAndUpdate({ key: 'payouts' }, { $set: { 'value.commissionPercent': rounded, 'value.at': new Date(), updatedBy: userId } }, { upsert: true });
  return rounded;
}

/** Fields stored on a payment ledger row when it is written. */
async function shareFor(baseAmount) {
  const commissionPercent = await getCommissionPercent();
  const base = money(baseAmount);
  const commissionAmount = money((base * commissionPercent) / 100);
  return { commissionPercent, commissionAmount, businessShare: money(base - commissionAmount) };
}

// Old rows (before payouts existed) have no businessShare: the whole base amount is the business's.
const SHARE = { $ifNull: ['$businessShare', '$baseAmount'] };

/** Balances for one business or (companyId omitted) every business that has earned anything. */
async function balances(companyId) {
  const match = companyId ? { company: new mongoose.Types.ObjectId(String(companyId)) } : {};
  const [earned, paid] = await Promise.all([
    PaymentLedger.aggregate([{ $match: match }, { $group: { _id: '$company', earned: { $sum: SHARE }, commission: { $sum: { $ifNull: ['$commissionAmount', 0] } }, received: { $sum: '$receivedAmount' }, payments: { $sum: 1 }, lastPaymentAt: { $max: '$createdAt' } } }]),
    PayoutLedger.aggregate([{ $match: match }, { $group: { _id: '$company', paid: { $sum: '$amount' }, payouts: { $sum: 1 }, lastPayoutAt: { $max: '$createdAt' } } }]),
  ]);
  const rows = new Map();
  for (const row of earned) rows.set(String(row._id), { companyId: String(row._id), earned: money(row.earned), commission: money(row.commission), received: money(row.received), payments: row.payments, lastPaymentAt: row.lastPaymentAt, paid: 0, payouts: 0, lastPayoutAt: null });
  for (const row of paid) {
    const current = rows.get(String(row._id)) || { companyId: String(row._id), earned: 0, commission: 0, received: 0, payments: 0, lastPaymentAt: null };
    rows.set(String(row._id), { ...current, paid: money(row.paid), payouts: row.payouts, lastPayoutAt: row.lastPayoutAt });
  }
  for (const row of rows.values()) row.due = money(row.earned - row.paid);
  return [...rows.values()];
}

async function balanceFor(companyId) {
  const [row] = await balances(companyId);
  return row || { companyId: String(companyId), earned: 0, commission: 0, received: 0, payments: 0, paid: 0, payouts: 0, due: 0, lastPaymentAt: null, lastPayoutAt: null };
}

const describeAccount = (account) => (account?.method && account.accountNumber
  ? `${account.method === 'bank' ? account.bankName || 'Bank' : account.method === 'easypaisa' ? 'Easypaisa' : 'JazzCash'} ${account.accountNumber}${account.accountTitle ? ` (${account.accountTitle})` : ''}`
  : '');

/** Record money sent to a business. A payout cannot exceed what is due; a reversal cancels an earlier payout. */
async function recordPayout({ companyId, amount, method, reference, note, reverses }, user) {
  const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
  if (!mongoose.isValidObjectId(companyId)) fail(400, 'Choose a business');
  const company = await Company.findById(companyId).select('name payoutAccount').lean();
  if (!company) fail(404, 'Business not found');
  let value = money(amount);
  let original = null;
  if (reverses) {
    original = await PayoutLedger.findOne({ entryId: String(reverses), company: company._id }).lean();
    if (!original || original.amount <= 0) fail(404, 'Payout to reverse not found');
    if (await PayoutLedger.exists({ reverses: original.entryId })) fail(409, 'That payout was already reversed');
    value = -original.amount;
  } else {
    if (!(value > 0)) fail(400, 'Enter the amount you sent');
    if (!METHODS.includes(method)) fail(400, 'Choose how the money was sent');
    const { due } = await balanceFor(company._id);
    if (value > due + 0.009) fail(409, `Only PKR ${due.toLocaleString('en-PK', { minimumFractionDigits: 2 })} is due to ${company.name}`);
  }
  const entry = await PayoutLedger.create({
    entryId: `PAY-OUT-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomInt(100000, 999999)}`,
    company: company._id,
    companyName: company.name,
    amount: value,
    method: original ? original.method : method,
    reference: String(reference || original?.reference || '').trim().slice(0, 120),
    sentTo: original ? original.sentTo : describeAccount(company.payoutAccount),
    note: String(note || (original ? `Reversal of ${original.entryId}` : '')).trim().slice(0, 500),
    reverses: original ? original.entryId : null,
    recordedBy: user._id,
    recordedByEmail: user.email || '',
  });
  return { entry, balance: await balanceFor(company._id), company };
}

module.exports = { METHODS, getCommissionPercent, setCommissionPercent, shareFor, balances, balanceFor, recordPayout, describeAccount };
