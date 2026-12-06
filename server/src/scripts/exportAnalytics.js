// Phase 6 data foundation: export operational data with personal details
// removed, as NDJSON files you can load into any free analytics tool (DuckDB,
// a notebook, BigQuery sandbox, Atlas Data Federation).
//   npm run export:analytics                 -> exports/analytics-<date>/
//   npm run export:analytics -- --days 90
//
// Removed: names, emails, phones, addresses, free-text notes, chat text,
// review text. IDs are replaced with salted hashes (ANALYTICS_SALT) so rows
// can still be joined. Coordinates are rounded to ~1 km.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const mongoose = require('mongoose');

const daysArg = process.argv.indexOf('--days');
const days = daysArg > 0 ? Number(process.argv[daysArg + 1]) : 365;
const salt = process.env.ANALYTICS_SALT || crypto.randomBytes(16).toString('hex');
const pseudo = (id) => (id ? crypto.createHash('sha256').update(`${salt}:${id}`).digest('hex').slice(0, 16) : null);
const coarse = (value) => (Number.isFinite(value) ? Math.round(value * 100) / 100 : null);
const cityOf = (location) => String(location || '').split(',').map((part) => part.trim()).filter(Boolean).pop() || '';

(async () => {
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak');
  const Booking = require('../models/Booking');
  const Review = require('../models/Review');
  const Company = require('../models/Company');
  const since = new Date(Date.now() - days * 86400000);
  const dir = path.join(__dirname, '..', '..', 'exports', `analytics-${new Date().toISOString().slice(0, 10)}`);
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, rows) => { fs.writeFileSync(path.join(dir, `${name}.ndjson`), rows.map((row) => JSON.stringify(row)).join('\n')); return rows.length; };

  const bookings = await Booking.find({ createdAt: { $gte: since } }).lean();
  const counts = {};
  counts.bookings = write('bookings', bookings.map((b) => ({
    id: pseudo(b._id), company: pseudo(b.company), customer: pseudo(b.customer), technician: pseudo(b.technician),
    service: b.serviceSnapshot?.name, category: b.serviceSnapshot?.category, kind: b.serviceSnapshot?.kind, quantity: b.quantity,
    fulfillment: b.fulfillment?.type, channel: b.channel || 'web', city: cityOf(b.location),
    destination: b.tracking?.destination ? { lat: coarse(b.tracking.destination.lat), lng: coarse(b.tracking.destination.lng) } : null,
    status: b.status, paymentMethod: b.paymentMethod, paymentStatus: b.paymentStatus, total: b.pricing?.finalTotal,
    createdAt: b.createdAt, scheduledAt: b.scheduledAt, cancelled: b.status === 'Cancelled',
    statusHistory: (b.statusHistory || []).map((h) => ({ status: h.status, at: h.at, byRole: h.byRole })),
    materials: (b.materials || []).map((m) => ({ name: m.name, quantity: m.quantity })),
    outcome: b.outcome || null,
  })));
  counts.reviews = write('reviews', (await Review.find({ createdAt: { $gte: since } }).select('company booking rating createdAt').lean())
    .map((r) => ({ id: pseudo(r._id), company: pseudo(r.company), booking: pseudo(r.booking), rating: r.rating, createdAt: r.createdAt })));
  counts.companies = write('companies', (await Company.find({}).select('city approvalStatus plan.tier createdAt').lean())
    .map((c) => ({ id: pseudo(c._id), city: c.city, status: c.approvalStatus, tier: c.plan?.tier || 'free', createdAt: c.createdAt })));
  fs.writeFileSync(path.join(dir, 'README.txt'), `Dastak analytics export, ${new Date().toISOString()}\nLast ${days} days. Personal details removed; IDs are salted hashes${process.env.ANALYTICS_SALT ? ' (stable with ANALYTICS_SALT)' : ' (random salt: not joinable across exports; set ANALYTICS_SALT to fix)'}.\n${JSON.stringify(counts)}\n`);
  console.log(`Exported ${JSON.stringify(counts)} to ${dir}`);
  await mongoose.disconnect();
})().catch((error) => { console.error(error); process.exit(1); });
