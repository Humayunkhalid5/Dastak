// Platform invoices (Phase 5.4). Super Admin: generate, list, record payment,
// void, download. Business owners and managers: list and download their own.
const mongoose = require('mongoose');
const { z } = require('zod');
const Company = require('../models/Company');
const PlatformInvoice = require('../models/PlatformInvoice');
const AuditEvent = require('../models/AuditEvent');
const billing = require('../billing/platformBilling');

const periodSchema = z.string().regex(billing.PERIOD, 'Period must look like 2026-12');
const paymentSchema = z.object({
  method: z.enum(['bank', 'jazzcash', 'easypaisa', 'cash', 'other']),
  reference: z.string().trim().max(120).regex(/^[\p{L}\p{N} ._\-/#]*$/u, 'Use letters, numbers and - / # only').default(''),
});
const reasonSchema = z.object({ reason: z.string().trim().min(3).max(300) });

const view = (invoice) => ({
  id: invoice._id, number: invoice.number, period: invoice.period, company: invoice.company, companyName: invoice.companyName,
  planTier: invoice.planTier, planLabel: invoice.planLabel, lines: invoice.lines, usage: invoice.usage, totalPKR: invoice.totalPKR,
  status: invoice.status, dueAt: invoice.dueAt, paidAt: invoice.paidAt, payment: { method: invoice.payment?.method || '', reference: invoice.payment?.reference || '' },
  voidReason: invoice.voidReason || '', createdAt: invoice.createdAt,
});

function sendPdf(res, invoice) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${invoice.number}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  billing.renderPdf(invoice, res);
}

async function invoiceById(id, filter = {}) {
  if (!mongoose.isValidObjectId(id)) return null;
  return PlatformInvoice.findOne({ _id: id, ...filter });
}

// ------------------------------------------------------------------ Super Admin
exports.adminList = async (req, res) => {
  const filter = {};
  if (req.query.period !== undefined) {
    const period = periodSchema.safeParse(req.query.period);
    if (!period.success) return res.status(400).json({ message: 'Period must look like 2026-12' });
    filter.period = period.data;
  }
  if (['due', 'paid', 'void'].includes(req.query.status)) filter.status = req.query.status;
  const rows = await PlatformInvoice.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  const totals = rows.reduce((sum, row) => {
    if (row.status === 'paid') sum.paidPKR += row.totalPKR;
    if (row.status === 'due') sum.duePKR += row.totalPKR;
    return sum;
  }, { paidPKR: 0, duePKR: 0 });
  return res.json({ invoices: rows.map(view), totals, currentPeriod: billing.currentPeriod() });
};

exports.adminGenerate = async (req, res) => {
  const period = periodSchema.safeParse(req.body?.period || billing.currentPeriod());
  if (!period.success) return res.status(400).json({ message: 'Period must look like 2026-12' });
  let summary;
  if (req.body?.companyId) {
    if (!mongoose.isValidObjectId(req.body.companyId)) return res.status(400).json({ message: 'Invalid company' });
    const company = await Company.findOne({ _id: req.body.companyId, approvalStatus: 'approved' }).lean();
    if (!company) return res.status(404).json({ message: 'Approved business not found' });
    const result = await billing.invoiceCompany(company, period.data, { includeFree: Boolean(req.body.includeFree) });
    summary = { period: period.data, created: result.created ? 1 : 0, existing: !result.created && result.invoice ? 1 : 0, skipped: result.invoice ? 0 : 1 };
  } else {
    summary = await billing.generateForPeriod(period.data);
  }
  await AuditEvent.create({ actor: req.user._id, action: 'billing.generate', targetType: 'User', targetId: req.user._id, reason: `${period.data}: ${summary.created} created`, requestId: req.requestId });
  return res.status(201).json({ summary });
};

exports.adminRecordPayment = async (req, res) => {
  const parsed = paymentSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: parsed.error.issues[0]?.message || 'Invalid payment' });
  const invoice = await invoiceById(req.params.id);
  if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
  if (invoice.status !== 'due') return res.status(409).json({ message: `This invoice is already ${invoice.status}` });
  invoice.status = 'paid';
  invoice.paidAt = new Date();
  invoice.payment = { ...parsed.data, recordedBy: req.user._id };
  await invoice.save();
  await AuditEvent.create({ actor: req.user._id, action: 'billing.payment', targetType: 'PlatformInvoice', targetId: invoice._id, reason: `${invoice.number} ${parsed.data.method} ${parsed.data.reference}`.trim(), requestId: req.requestId });
  return res.json({ invoice: view(invoice) });
};

exports.adminVoid = async (req, res) => {
  const parsed = reasonSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ message: 'Give a reason (3–300 characters)' });
  const invoice = await invoiceById(req.params.id);
  if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
  if (invoice.status === 'paid') return res.status(409).json({ message: 'A paid invoice cannot be voided' });
  invoice.status = 'void';
  invoice.voidReason = parsed.data.reason;
  await invoice.save();
  await AuditEvent.create({ actor: req.user._id, action: 'billing.void', targetType: 'PlatformInvoice', targetId: invoice._id, reason: parsed.data.reason, requestId: req.requestId });
  return res.json({ invoice: view(invoice) });
};

exports.adminPdf = async (req, res) => {
  const invoice = await invoiceById(req.params.id);
  if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
  return sendPdf(res, invoice);
};

// ------------------------------------------------------------------ business
exports.companyList = async (req, res) => {
  const rows = await PlatformInvoice.find({ company: req.company._id }).sort({ period: -1 }).limit(36).lean();
  return res.json({ invoices: rows.map(view) });
};

exports.companyPdf = async (req, res) => {
  const invoice = await invoiceById(req.params.id, { company: req.company._id });
  if (!invoice) return res.status(404).json({ message: 'Invoice not found' });
  return sendPdf(res, invoice);
};
