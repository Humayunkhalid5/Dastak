// Business payouts (see src/payments/payouts.js).
const mongoose = require('mongoose');
const Company = require('../models/Company');
const PaymentLedger = require('../models/PaymentLedger');
const PayoutLedger = require('../models/PayoutLedger');
const AuditEvent = require('../models/AuditEvent');
const payouts = require('../payments/payouts');
const { emitTo, getIo } = require('../realtime/emit');
const { createNotification } = require('./notificationController');

const companyIdOf = (req) => req.company?._id || req.user.company?._id || req.user.company;
const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const pkr = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/* ---------------------------------------------------------------- business */

exports.companySummary = async (req, res) => {
  const companyId = companyIdOf(req);
  const [balance, commissionPercent, history, earnings, company] = await Promise.all([
    payouts.balanceFor(companyId),
    payouts.getCommissionPercent(),
    PayoutLedger.find({ company: companyId }).select('-recordedBy').sort({ createdAt: -1 }).limit(100).lean(),
    PaymentLedger.find({ company: companyId })
      .select('entryId bookingReference serviceName customerName baseAmount receivedAmount commissionPercent commissionAmount businessShare paymentChannel createdAt')
      .sort({ createdAt: -1 }).limit(100).lean(),
    Company.findById(companyId).select('payoutAccount').lean(),
  ]);
  return res.json({
    balance,
    commissionPercent,
    payouts: history,
    earnings: earnings.map((row) => ({ ...row, businessShare: row.businessShare ?? row.baseAmount })),
    payoutAccount: company?.payoutAccount || {},
  });
};

exports.updatePayoutAccount = async (req, res) => {
  const method = ['easypaisa', 'jazzcash', 'bank'].includes(req.body?.method) ? req.body.method : '';
  const accountTitle = text(req.body?.accountTitle, 80);
  const accountNumber = text(req.body?.accountNumber, 40).replace(/\s+/g, '').toUpperCase();
  const bankName = method === 'bank' ? text(req.body?.bankName, 60) : '';
  if (!method) return res.status(400).json({ message: 'Choose Easypaisa, JazzCash or bank account' });
  if (accountTitle.length < 3) return res.status(400).json({ message: 'Enter the account title exactly as the bank or wallet shows it' });
  if (method === 'bank' ? !/^PK\d{2}[A-Z]{4}[A-Z0-9]{16}$/.test(accountNumber) : !/^03\d{9}$/.test(accountNumber)) {
    return res.status(400).json({ message: method === 'bank' ? 'Enter a valid Pakistani IBAN (24 characters, starts with PK)' : 'Enter the 11-digit mobile number of the wallet, e.g. 03001234567' });
  }
  if (method === 'bank' && bankName.length < 2) return res.status(400).json({ message: 'Enter the bank name' });
  const payoutAccount = { method, accountTitle, accountNumber, bankName, updatedAt: new Date() };
  await Company.updateOne({ _id: companyIdOf(req) }, { $set: { payoutAccount } });
  await AuditEvent.create({ actor: req.user._id, action: 'payout.account_update', targetType: 'Company', targetId: companyIdOf(req), reason: `${method} ${accountNumber.slice(-4)}`, requestId: req.requestId }).catch(() => null);
  emitTo('super-admins', 'platform:updated', { type: 'payouts' });
  return res.json({ payoutAccount });
};

/* ---------------------------------------------------------------- Super Admin */

exports.adminSummary = async (req, res) => {
  const [rows, commissionPercent, history] = await Promise.all([
    payouts.balances(),
    payouts.getCommissionPercent(),
    PayoutLedger.find({}).select('-recordedBy').sort({ createdAt: -1 }).limit(100).lean(),
  ]);
  const companies = await Company.find({ _id: { $in: rows.map((row) => row.companyId) } }).select('name city payoutAccount').lean();
  const byId = new Map(companies.map((company) => [String(company._id), company]));
  const businesses = rows
    .map((row) => ({ ...row, name: byId.get(row.companyId)?.name || 'Removed business', city: byId.get(row.companyId)?.city || '', payoutAccount: byId.get(row.companyId)?.payoutAccount || {}, sendTo: payouts.describeAccount(byId.get(row.companyId)?.payoutAccount) }))
    .sort((a, b) => b.due - a.due);
  const totals = businesses.reduce((sum, row) => ({
    received: sum.received + row.received, earned: sum.earned + row.earned, commission: sum.commission + row.commission, paid: sum.paid + row.paid, due: sum.due + row.due,
  }), { received: 0, earned: 0, commission: 0, paid: 0, due: 0 });
  for (const key of Object.keys(totals)) totals[key] = Math.round(totals[key] * 100) / 100;
  return res.json({ commissionPercent, businesses, payouts: history, totals });
};

exports.adminSetCommission = async (req, res) => {
  const commissionPercent = await payouts.setCommissionPercent(req.body?.commissionPercent, req.user._id);
  await AuditEvent.create({ actor: req.user._id, action: 'payout.commission', targetType: 'Platform', targetId: req.user._id, reason: `${commissionPercent}%`, requestId: req.requestId }).catch(() => null);
  emitTo('super-admins', 'platform:updated', { type: 'payouts' });
  return res.json({ commissionPercent });
};

exports.adminRecordPayout = async (req, res) => {
  const { companyId, amount, method, reference, note, reverses } = req.body || {};
  if (reverses && !mongoose.isValidObjectId(companyId)) return res.status(400).json({ message: 'Choose a business' });
  const result = await payouts.recordPayout({ companyId, amount, method, reference, note, reverses }, req.user);
  const { entry, balance, company } = result;
  await AuditEvent.create({ actor: req.user._id, action: entry.amount < 0 ? 'payout.reverse' : 'payout.record', targetType: 'Company', targetId: company._id, reason: `${entry.entryId} ${entry.amount}`, requestId: req.requestId }).catch(() => null);
  const payload = { type: entry.amount < 0 ? 'payout:reversed' : 'payout:recorded', entry: { ...entry.toObject(), recordedBy: undefined }, balance, companyName: company.name };
  emitTo([`company:${company._id}`, 'super-admins'], 'payout:event', payload);
  emitTo('super-admins', 'platform:updated', { type: 'payouts' });
  await createNotification({
    recipientCompany: company._id,
    title: entry.amount < 0 ? 'Payout reversed' : 'Payout sent',
    message: entry.amount < 0
      ? `Dastak reversed payout ${entry.reverses} (${pkr(-entry.amount)}). Balance due to you: ${pkr(balance.due)}.`
      : `Dastak sent you ${pkr(entry.amount)} by ${entry.method}${entry.reference ? ` (ref ${entry.reference})` : ''}. Balance still due: ${pkr(balance.due)}.`,
    type: 'payment',
    referenceId: entry.entryId,
    link: '/company/payouts',
    io: getIo(),
  }).catch(() => null);
  return res.status(201).json({ entry, balance });
};
