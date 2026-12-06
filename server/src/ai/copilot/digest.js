// Daily owner digest (Phase 4.8). Built from plain database counts, so it is
// free, works without an LLM key and never invents numbers.
//
// A ticker in the process that runs jobs checks every 15 minutes which
// companies are due (their local digest hour has passed and nothing was sent
// today), claims each one atomically and enqueues an `ai.digest` job.
const Booking = require('../../models/Booking');
const ChatMessage = require('../../models/ChatMessage');
const Company = require('../../models/Company');
const Inventory = require('../../models/Inventory');
const Payment = require('../../models/Payment');
const Review = require('../../models/Review');
const AiConversationState = require('../../models/AiConversationState');
const AiKnowledgeGap = require('../../models/AiKnowledgeGap');
const Notification = require('../../models/Notification');
const { emitTo } = require('../../realtime/emit');
const logger = require('../../utils/logger');

const DAY = 24 * 3600 * 1000;
const pkr = (value) => `PKR ${Math.round(value || 0).toLocaleString('en-PK')}`;
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

function localParts(date, timeZone = 'Asia/Karachi') {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(date).map((part) => [part.type, part.value]));
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
  } catch {
    return localParts(date, 'Asia/Karachi');
  }
}

async function buildDigest(company, now = new Date()) {
  const id = company._id;
  const since = new Date(now.getTime() - DAY);
  const [revenue, newBookings, completed, pending, waiting, handoffs, lowStock, badReviews, gaps] = await Promise.all([
    Payment.aggregate([{ $match: { company: id, status: 'recorded', recordedAt: { $gte: since } } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
    Booking.countDocuments({ company: id, createdAt: { $gte: since }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } }),
    Booking.countDocuments({ company: id, status: { $in: ['Completed', 'Paid'] }, updatedAt: { $gte: since } }),
    Booking.countDocuments({ company: id, status: 'Pending', 'serviceSnapshot.name': { $ne: 'General company inquiry' } }),
    ChatMessage.distinct('booking', { company: id, senderRole: 'customer', readAt: null }),
    AiConversationState.countDocuments({ company: id, mode: 'handoff_pending' }),
    Inventory.find({ company: id, $expr: { $lte: ['$quantity', '$reorderLevel'] } }).select('name quantity').limit(5).lean(),
    Review.find({ company: id, rating: { $lte: 2 }, createdAt: { $gte: since } }).select('rating comment').limit(3).lean(),
    AiKnowledgeGap.countDocuments({ company: id, status: 'open' }),
  ]);
  const counts = {
    revenuePKR: revenue[0]?.total || 0, newBookings, completed, pending,
    waitingChats: waiting.length, handoffs, lowStock: lowStock.length, badReviews: badReviews.length, knowledgeGaps: gaps,
  };
  const lines = [
    `${pkr(counts.revenuePKR)} recorded, ${newBookings} new booking${newBookings === 1 ? '' : 's'}, ${completed} completed in the last 24 hours.`,
  ];
  if (handoffs) lines.push(`${handoffs} chat${handoffs === 1 ? '' : 's'} handed to your team by the AI assistant.`);
  if (counts.waitingChats) lines.push(`${counts.waitingChats} customer chat${counts.waitingChats === 1 ? ' is' : 's are'} waiting for a reply.`);
  if (pending) lines.push(`${pending} booking${pending === 1 ? '' : 's'} still pending assignment.`);
  if (lowStock.length) lines.push(`Low stock: ${lowStock.map((item) => `${item.name} (${item.quantity})`).join(', ')}.`);
  if (badReviews.length) lines.push(`${badReviews.length} new review${badReviews.length === 1 ? '' : 's'} rated 2 stars or less.`);
  if (gaps) lines.push(`${gaps} question${gaps === 1 ? '' : 's'} the AI assistant could not answer. Add answers on the AI assistant page.`);
  const attention = handoffs + counts.waitingChats + lowStock.length + badReviews.length;
  const title = attention ? `Daily digest: ${attention} ${attention === 1 ? 'thing needs' : 'things need'} you` : 'Daily digest: all clear';
  const html = `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;padding:28px;color:#0f172a"><h1 style="font-size:20px">${escapeHtml(title)}</h1><p>Hello ${escapeHtml(company.name)},</p><ul style="line-height:1.7;color:#334155">${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul><p style="margin-top:24px;color:#64748b">Dastak</p></div>`;
  return { title, lines, counts, html, generatedAt: now };
}

/** Send one company's digest (in-app notification, plus email if enabled). */
async function sendDigest(companyId, now = new Date()) {
  const company = await Company.findById(companyId);
  if (!company) return { skipped: 'missing' };
  const digest = await buildDigest(company, now);
  const notification = await Notification.create({
    recipientCompany: company._id, title: digest.title, message: digest.lines.join(' '), type: 'ai', link: '/company/dashboard', read: false,
  });
  emitTo(`company:${company._id}`, 'notification:new', notification);
  let email = null;
  if (company.aiSettings?.digest?.email && company.email) {
    email = await require('../../utils/mailer').sendEmail({ to: company.email, subject: `Dastak ${digest.title.toLowerCase()}`, html: digest.html })
      .catch((error) => ({ delivered: false, reason: error.message }));
  }
  return { sent: true, title: digest.title, email };
}

/** Claim and enqueue every company whose digest is due. Safe on many processes. */
async function tick(now = new Date()) {
  const companies = await Company.find({ approvalStatus: 'approved', 'aiSettings.digest.enabled': true })
    .select('aiSettings.timezone aiSettings.digest').lean();
  const { enqueue, QUEUE_NAMES } = require('../../queues');
  let queued = 0;
  for (const company of companies) {
    const settings = company.aiSettings || {};
    const local = localParts(now, settings.timezone);
    if (local.hour < (settings.digest?.hour ?? 8) || settings.digest?.lastSentDay === local.day) continue;
    const claimed = await Company.updateOne(
      { _id: company._id, 'aiSettings.digest.lastSentDay': { $ne: local.day } },
      { $set: { 'aiSettings.digest.lastSentDay': local.day } },
    );
    if (!claimed.modifiedCount) continue;
    await enqueue(QUEUE_NAMES.AI, 'ai.digest', { companyId: String(company._id) }, { jobId: `digest:${company._id}:${local.day}` });
    queued += 1;
  }
  return queued;
}

let timer = null;
function startDigestScheduler({ everyMs = 15 * 60 * 1000 } = {}) {
  if (timer || String(process.env.AI_DIGEST_SCHEDULER).toLowerCase() === 'false') return;
  const run = () => tick().catch((error) => logger.warn({ err: error.message }, 'digest tick failed'));
  timer = setInterval(run, everyMs);
  timer.unref?.();
  setTimeout(run, 30 * 1000).unref?.();
}
function stopDigestScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { buildDigest, sendDigest, tick, startDigestScheduler, stopDigestScheduler, localParts };
