const fs = require('fs');
const path = require('path');
// Platform billing (Phase 5.4): monthly plan invoices for businesses, with the
// month's AI usage shown on them, as PDFs. Payment is recorded by the Super
// Admin after a bank transfer, JazzCash or Easypaisa payment arrives. No card
// or wallet details are collected or stored.
const PDFDocument = require('pdfkit');
const Company = require('../models/Company');
const AiUsage = require('../models/AiUsage');
const PlatformInvoice = require('../models/PlatformInvoice');
const { planFor } = require('../config/plans');

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const DUE_DAYS = Number.parseInt(process.env.BILLING_DUE_DAYS, 10) || 10;

function periodBounds(period) {
  if (!PERIOD.test(String(period))) throw Object.assign(new Error('Period must look like 2026-12'), { status: 400 });
  const [year, month] = period.split('-').map(Number);
  return { start: new Date(Date.UTC(year, month - 1, 1)), end: new Date(Date.UTC(year, month, 1)) };
}

function currentPeriod(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

async function usageFor(companyId, period) {
  const { start, end } = periodBounds(period);
  const [row] = await AiUsage.aggregate([
    { $match: { company: companyId, createdAt: { $gte: start, $lt: end } } },
    { $group: { _id: null, calls: { $sum: 1 }, tokens: { $sum: { $add: ['$inputTokens', '$outputTokens'] } }, replies: { $sum: { $cond: [{ $and: [{ $eq: ['$feature', 'chat_reply'] }, { $eq: ['$status', 'ok'] }] }, 1, 0] } } } },
  ]);
  return { aiReplies: row?.replies || 0, modelCalls: row?.calls || 0, tokens: row?.tokens || 0 };
}

async function nextNumber(period) {
  const count = await PlatformInvoice.countDocuments({ period });
  return `DST-INV-${period}-${String(count + 1).padStart(4, '0')}`;
}

/**
 * Create the invoice for one business and month. Free-plan businesses get no
 * invoice unless `includeFree` is set. Running it twice for the same month
 * returns the existing invoice (unique company + period).
 */
async function invoiceCompany(company, period, { includeFree = false } = {}) {
  const existing = await PlatformInvoice.findOne({ company: company._id, period });
  if (existing) return { invoice: existing, created: false };
  const plan = planFor(company);
  if (!plan.pricePKR && !includeFree) return { invoice: null, created: false, skipped: 'free_plan' };
  const usage = await usageFor(company._id, period);
  const lines = [{ description: `${plan.label} plan, ${period}`, quantity: 1, unitPricePKR: plan.pricePKR, amountPKR: plan.pricePKR }];
  const { end } = periodBounds(period);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const invoice = await PlatformInvoice.create({
        number: await nextNumber(period),
        company: company._id,
        period,
        companyName: company.name,
        companyEmail: company.email || '',
        planTier: plan.tier,
        planLabel: plan.label,
        lines,
        usage: { ...usage, aiReplyLimit: plan.aiReplies },
        totalPKR: lines.reduce((sum, line) => sum + line.amountPKR, 0),
        dueAt: new Date(Math.max(end.getTime(), Date.now()) + DUE_DAYS * 86400000),
      });
      return { invoice, created: true };
    } catch (error) {
      if (error.code !== 11000) throw error;
      const raced = await PlatformInvoice.findOne({ company: company._id, period });
      if (raced) return { invoice: raced, created: false };
      // Same number taken by a parallel run: try the next one.
    }
  }
  throw new Error('Could not allocate an invoice number');
}

/** Invoices for every approved business on a paid plan for the month. */
async function generateForPeriod(period) {
  periodBounds(period);
  const companies = await Company.find({ approvalStatus: 'approved', 'plan.tier': { $in: ['pro', 'business'] } }).select('name email plan').lean();
  const summary = { period, created: 0, existing: 0, skipped: 0 };
  for (const company of companies) {
    const result = await invoiceCompany(company, period);
    if (result.created) summary.created += 1;
    else if (result.invoice) summary.existing += 1;
    else summary.skipped += 1;
  }
  return summary;
}

const pkr = (value) => `PKR ${Number(value || 0).toLocaleString('en-PK')}`;
const day = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '-');

/** Writes the invoice PDF to a stream (an Express response). */
function renderPdf(invoice, stream) {
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Invoice ${invoice.number}`, Author: 'Dastak' } });
  doc.pipe(stream);
  const mark = path.join(__dirname, '../../assets/dastak-mark.png');
  if (fs.existsSync(mark)) doc.image(mark, 50, 42, { width: 40 });
  doc.fontSize(22).fillColor('#1F365D').text('Dastak', 98, 50, { continued: true }).fontSize(12).fillColor('#005A9C').text('   Invoice');
  doc.x = 50;
  doc.moveDown(0.6);
  doc.moveDown(0.5).fontSize(10).fillColor('#374C6B');
  doc.text(`Invoice number: ${invoice.number}`);
  doc.text(`Billing month: ${invoice.period}`);
  doc.text(`Issued: ${day(invoice.createdAt)}    Due: ${day(invoice.dueAt)}`);
  doc.text(`Status: ${invoice.status === 'paid' ? `Paid on ${day(invoice.paidAt)}` : invoice.status === 'void' ? 'Void' : 'Due'}`);
  doc.moveDown().fontSize(11).fillColor('#11213A').text('Billed to');
  doc.fontSize(10).fillColor('#374C6B').text(invoice.companyName);
  if (invoice.companyEmail) doc.text(invoice.companyEmail);

  doc.moveDown().fontSize(11).fillColor('#11213A');
  const top = doc.y;
  doc.text('Description', 50, top).text('Qty', 330, top, { width: 40, align: 'right' }).text('Unit price', 380, top, { width: 80, align: 'right' }).text('Amount', 470, top, { width: 80, align: 'right' });
  doc.moveTo(50, doc.y + 4).lineTo(550, doc.y + 4).strokeColor('#A0E0EF').stroke();
  doc.fontSize(10).fillColor('#374C6B');
  for (const line of invoice.lines) {
    const y = doc.y + 10;
    doc.text(line.description, 50, y, { width: 270 }).text(String(line.quantity), 330, y, { width: 40, align: 'right' })
      .text(pkr(line.unitPricePKR), 380, y, { width: 80, align: 'right' }).text(pkr(line.amountPKR), 470, y, { width: 80, align: 'right' });
  }
  doc.moveDown(1.5).fontSize(12).fillColor('#11213A').text(`Total: ${pkr(invoice.totalPKR)}`, 50, doc.y, { width: 500, align: 'right' });

  doc.moveDown(1.5).fontSize(11).fillColor('#11213A').text('AI assistant usage this month', 50);
  doc.fontSize(10).fillColor('#374C6B')
    .text(`AI replies to customers: ${invoice.usage?.aiReplies || 0} of ${invoice.usage?.aiReplyLimit || 0} included`)
    .text(`Model calls: ${invoice.usage?.modelCalls || 0}    Tokens: ${Number(invoice.usage?.tokens || 0).toLocaleString('en-PK')}`);

  doc.moveDown(1.5).fontSize(9).fillColor('#506480')
    .text(process.env.BILLING_PAYMENT_INSTRUCTIONS || 'Pay by bank transfer, JazzCash or Easypaisa using the details Dastak support sends you, and quote the invoice number as the reference. Payments are confirmed by Dastak staff.');
  if (invoice.payment?.reference) doc.text(`Payment reference: ${invoice.payment.reference} (${invoice.payment.method || 'recorded'})`);
  doc.end();
}

module.exports = { currentPeriod, periodBounds, usageFor, invoiceCompany, generateForPeriod, renderPdf, PERIOD };
