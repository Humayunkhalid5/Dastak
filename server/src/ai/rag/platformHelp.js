// Dastak's own help content (how booking, payment, tracking and reviews
// work), shared by every company's assistant as `scope: 'platform'` items.
// Created once on startup if missing; edit them later from the database or
// the Super Admin console (Phase 5).
const AiKnowledgeItem = require('../../models/AiKnowledgeItem');
const { scheduleIngest } = require('./indexer');

const HELP = [
  {
    title: 'How booking works on Dastak',
    body: 'Customers book a service or order a product from the business page on Dastak. The business sees the request, accepts it and assigns staff when needed. The customer can follow every step under My bookings, where each status (for example Requested, Staff assigned, On the way, Completed) is shown with its time. A booking can be cancelled from My bookings while it is still pending.',
  },
  {
    title: 'Paying on Dastak',
    body: 'Businesses on Dastak accept cash on completion or an invoice. When a business records a payment, the receipt and invoice appear under Payments in the customer portal. Card payments are only available where the business has turned them on.',
  },
  {
    title: 'Live tracking',
    body: 'For on-site visits and deliveries, Dastak shows the staff member on a live map once they are on the way, with an estimated arrival time when the business shares it. Open the booking under My bookings and choose Track.',
  },
  {
    title: 'Reviews and support',
    body: 'After a job is completed the customer can rate the business and leave a review from My bookings. For problems with the Dastak website itself (not a business), customers can contact Dastak support from the Contact page.',
  },
];

async function ensurePlatformHelp() {
  const existing = await AiKnowledgeItem.countDocuments({ scope: 'platform' });
  if (existing) return 0;
  const items = await AiKnowledgeItem.insertMany(HELP.map((entry) => ({ ...entry, scope: 'platform', company: null, type: 'note', origin: 'manual' })));
  await Promise.all(items.map((item) => scheduleIngest(item._id)));
  return items.length;
}

module.exports = { ensurePlatformHelp, HELP };
