// 6.7 Fraud and quality signals for the Super Admin. Rules, not a trained
// model: there are no labelled fraud cases yet. Each flag says why it was
// raised and what to look at; nothing is removed automatically. When the admin
// dismisses or acts on a flag, that decision is stored (TrustFlag), which is
// the labelled data a learned model could use later.
const Review = require('../models/Review');
const Company = require('../models/Company');
const Booking = require('../models/Booking');
const User = require('../models/User');
const ChatMessage = require('../models/ChatMessage');

const DAY = 86400000;
const normalise = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const digits = (value) => String(value || '').replace(/\D/g, '').replace(/^92/, '0');
// Asking customers to pay outside the platform or move to another number.
const OFF_PLATFORM = /\b(pay|send|transfer)\b.{0,40}\b(jazz ?cash|easy ?paisa|my account|personal account|outside)\b|\bwhats ?app\b.{0,20}\b03\d{2}|\badvance (payment|pay)\b/i;

function flag(kind, severity, target, reason, evidence = {}) {
  return { key: `${kind}:${target.type}:${target.id}`, kind, severity, target, reason, evidence };
}

/** Pure rules over loaded rows (exported for tests). */
function reviewFlags({ reviews, users, companies, bookings, now = new Date() }) {
  const flags = [];
  const userById = new Map(users.map((user) => [String(user._id), user]));
  const companyById = new Map(companies.map((company) => [String(company._id), company]));
  const bookingById = new Map(bookings.map((booking) => [String(booking._id), booking]));

  // Bursts: many reviews for one business inside 24 hours.
  const byCompany = new Map();
  for (const review of reviews) {
    const id = String(review.company);
    byCompany.set(id, [...(byCompany.get(id) || []), review]);
  }
  for (const [companyId, list] of byCompany) {
    const sorted = list.map((review) => new Date(review.createdAt).getTime()).sort((a, b) => a - b);
    let best = 0; let start = 0;
    for (let end = 0; end < sorted.length; end += 1) {
      while (sorted[end] - sorted[start] > DAY) start += 1;
      best = Math.max(best, end - start + 1);
    }
    const company = companyById.get(companyId);
    if (best >= 5) flags.push(flag('review_burst', best >= 10 ? 'high' : 'medium', { type: 'Company', id: companyId, name: company?.name || 'Business' }, `${best} reviews within 24 hours`, { reviewsIn24h: best, totalReviews: list.length }));
  }

  // Same text posted by different accounts.
  const byText = new Map();
  for (const review of reviews) {
    const text = normalise(review.comment);
    if (text.length < 12) continue;
    byText.set(text, [...(byText.get(text) || []), review]);
  }
  for (const [text, list] of byText) {
    const authors = new Set(list.map((review) => String(review.customer)));
    if (authors.size >= 2) {
      for (const review of list) flags.push(flag('duplicate_review_text', 'medium', { type: 'Review', id: String(review._id), name: companyById.get(String(review.company))?.name || 'Review' }, `The same review text was posted by ${authors.size} different accounts`, { text: text.slice(0, 120), accounts: authors.size }));
    }
  }

  for (const review of reviews) {
    const author = userById.get(String(review.customer));
    const company = companyById.get(String(review.company));
    const ageDays = author ? (new Date(review.createdAt) - new Date(author.createdAt)) / DAY : null;
    if (ageDays != null && ageDays < 2 && (review.rating === 5 || review.rating === 1)) {
      flags.push(flag('new_account_review', 'low', { type: 'Review', id: String(review._id), name: company?.name || 'Review' }, `${review.rating}★ review from an account made ${ageDays < 1 ? 'the same day' : 'a day before'}`, { rating: review.rating, accountAgeDays: Math.round(ageDays * 10) / 10 }));
    }
    const booking = bookingById.get(String(review.booking));
    if (booking && !['Completed', 'Paid'].includes(booking.status)) {
      flags.push(flag('review_without_finished_job', 'high', { type: 'Review', id: String(review._id), name: company?.name || 'Review' }, `Review on a job that is "${booking.status}"`, { bookingStatus: booking.status, reference: booking.reference }));
    }
    if (company && String(company.owner) === String(review.customer)) {
      flags.push(flag('self_review', 'high', { type: 'Review', id: String(review._id), name: company.name }, 'The business owner reviewed their own business', {}));
    }
  }

  // One account reviewing many businesses in a day.
  const byAuthorDay = new Map();
  for (const review of reviews) {
    const key = `${review.customer}:${new Date(review.createdAt).toISOString().slice(0, 10)}`;
    byAuthorDay.set(key, (byAuthorDay.get(key) || 0) + 1);
  }
  for (const [key, count] of byAuthorDay) {
    if (count < 4) continue;
    const userId = key.split(':')[0];
    flags.push(flag('review_spree', 'medium', { type: 'User', id: userId, name: userById.get(userId)?.name || 'Customer' }, `${count} reviews on one day`, { reviews: count }));
  }
  void now;
  return flags;
}

function companyFlags({ companies, bookingStats }) {
  const flags = [];
  const groups = (pick) => {
    const map = new Map();
    for (const company of companies) {
      const value = pick(company);
      if (value) map.set(value, [...(map.get(value) || []), company]);
    }
    return [...map.values()].filter((list) => list.length > 1);
  };
  for (const [kind, label, pick] of [
    ['shared_phone', 'phone number', (company) => (digits(company.phone).length >= 10 ? digits(company.phone) : '')],
    ['shared_registration', 'registration number', (company) => normalise(company.registrationNumber).replace(/\s/g, '')],
  ]) {
    for (const list of groups(pick)) {
      // One flag per group, on the newest listing: the older ones are usually the original.
      const sorted = [...list].sort((x, y) => new Date(y.createdAt || 0) - new Date(x.createdAt || 0));
      const [company, ...others] = sorted;
      flags.push(flag(kind, kind === 'shared_registration' ? 'high' : 'medium', { type: 'Company', id: String(company._id), name: company.name }, `Same ${label} as ${others.map((other) => other.name).slice(0, 3).join(', ')}${others.length > 3 ? ` and ${others.length - 3} more` : ''}`, { others: others.length, otherIds: others.slice(0, 10).map((other) => String(other._id)) }));
    }
  }
  for (const company of companies) {
    const stats = bookingStats.get(String(company._id));
    if (!stats || stats.total < 10) continue;
    const cancelRate = stats.cancelled / stats.total;
    if (cancelRate >= 0.4) flags.push(flag('high_cancellations', cancelRate >= 0.6 ? 'high' : 'medium', { type: 'Company', id: String(company._id), name: company.name }, `${Math.round(cancelRate * 100)}% of ${stats.total} recent jobs were cancelled`, stats));
  }
  return flags;
}

function customerFlags({ customerStats, users }) {
  const flags = [];
  const userById = new Map(users.map((user) => [String(user._id), user]));
  for (const [id, stats] of customerStats) {
    if (stats.total >= 5 && (stats.cancelled + stats.noShows) / stats.total >= 0.6) {
      flags.push(flag('customer_cancels', 'low', { type: 'User', id, name: userById.get(id)?.name || 'Customer' }, `${stats.cancelled} cancelled and ${stats.noShows} no-shows out of ${stats.total} bookings`, stats));
    }
  }
  return flags;
}

function chatFlags({ messages, companies }) {
  const flags = [];
  const companyById = new Map(companies.map((company) => [String(company._id), company]));
  // The same message pasted into many chats (spam).
  const bySenderText = new Map();
  for (const message of messages) {
    const key = `${message.sender}:${normalise(message.text)}`;
    if (normalise(message.text).length < 15) continue;
    const entry = bySenderText.get(key) || { message, chats: new Set() };
    entry.chats.add(String(message.booking));
    bySenderText.set(key, entry);
  }
  for (const { message, chats } of bySenderText.values()) {
    if (chats.size >= 5) flags.push(flag('chat_spam', 'medium', { type: 'User', id: String(message.sender), name: message.senderRole === 'company' ? companyById.get(String(message.company))?.name || 'Business' : 'Customer' }, `Same message sent in ${chats.size} different chats`, { text: String(message.text).slice(0, 120), chats: chats.size }));
  }
  // Businesses asking customers to pay outside Dastak.
  const offPlatform = new Map();
  for (const message of messages) {
    if (message.senderRole !== 'company' || !OFF_PLATFORM.test(message.text)) continue;
    const id = String(message.company);
    offPlatform.set(id, [...(offPlatform.get(id) || []), message]);
  }
  for (const [id, list] of offPlatform) {
    flags.push(flag('off_platform_payment', list.length >= 3 ? 'high' : 'medium', { type: 'Company', id, name: companyById.get(id)?.name || 'Business' }, `${list.length} message${list.length === 1 ? '' : 's'} asking for payment outside Dastak`, { example: String(list[0].text).slice(0, 120) }));
  }
  return flags;
}

const SEVERITY = { high: 3, medium: 2, low: 1 };

/** Scan the last `days` days and return flags, highest severity first. */
async function scan({ days = 30, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * DAY);
  const [reviews, companies, messages] = await Promise.all([
    Review.find({ createdAt: { $gte: since } }).select('customer company booking rating comment createdAt published').lean(),
    Company.find({ approvalStatus: { $in: ['pending', 'approved'] } }).select('name owner phone registrationNumber createdAt').lean(),
    ChatMessage.find({ createdAt: { $gte: since }, senderRole: { $in: ['customer', 'company'] } }).select('booking company sender senderRole text createdAt').limit(20000).lean(),
  ]);
  const userIds = [...new Set(reviews.map((review) => String(review.customer)))];
  const [users, bookings, bookingAgg, customerAgg] = await Promise.all([
    User.find({ _id: { $in: userIds } }).select('name createdAt').lean(),
    Booking.find({ _id: { $in: reviews.map((review) => review.booking) } }).select('status reference').lean(),
    Booking.aggregate([{ $match: { createdAt: { $gte: since }, 'serviceSnapshot.name': { $ne: 'General company inquiry' } } }, { $group: { _id: '$company', total: { $sum: 1 }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'Cancelled'] }, 1, 0] } } } }]),
    Booking.aggregate([{ $match: { createdAt: { $gte: since }, customer: { $ne: null } } }, { $group: { _id: '$customer', total: { $sum: 1 }, cancelled: { $sum: { $cond: [{ $eq: ['$status', 'Cancelled'] }, 1, 0] } }, noShows: { $sum: { $cond: [{ $eq: ['$outcome.noShow', true] }, 1, 0] } } } }]),
  ]);
  const customerStats = new Map(customerAgg.map((row) => [String(row._id), { total: row.total, cancelled: row.cancelled, noShows: row.noShows }]));
  const customerUsers = await User.find({ _id: { $in: [...customerStats.keys()] } }).select('name createdAt').lean();
  const flags = [
    ...reviewFlags({ reviews, users, companies, bookings, now }),
    ...companyFlags({ companies, bookingStats: new Map(bookingAgg.map((row) => [String(row._id), { total: row.total, cancelled: row.cancelled }])) }),
    ...customerFlags({ customerStats, users: customerUsers }),
    ...chatFlags({ messages, companies }),
  ];
  // One flag per key.
  const unique = [...new Map(flags.map((item) => [item.key, item])).values()];
  return unique.sort((a, b) => SEVERITY[b.severity] - SEVERITY[a.severity] || a.kind.localeCompare(b.kind));
}

module.exports = { scan, reviewFlags, companyFlags, customerFlags, chatFlags, OFF_PLATFORM };
