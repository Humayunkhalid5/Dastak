// Removes the generated demo catalogue (the ~2,000 "<City> Home Solutions" style
// businesses owned by owner.*@dastak.local) and everything attached to them, so
// a pilot database holds only real businesses. Their seeded phone numbers come
// in pairs, which is what filled the Trust & quality queue with shared_phone flags.
//
//   npm run demo:remove            dry run: counts what would go, deletes nothing
//   npm run demo:remove -- --yes   delete it
//
// Kept: every business a real person signed up, the six named demo businesses
// you can sign in to (company@dastak.local etc.), all customers and admins, and
// any business with a payment or payout ledger row (ledgers are permanent).
//
// To stop the catalogue coming back on the next development start, set
// SEED_CITY_CATALOGUE=false in server/.env. Production never seeds demo data.
require('dotenv').config();
const mongoose = require('mongoose');
const connectDB = require('../config/db');

const NAMED_DEMO = ['lahore-home-solutions-main', 'karachi-product-hub-main', 'capital-auto-response', 'multan-commercial-motors', 'peshawar-roadworks', 'quetta-digital-retail-main'];
const DEMO_OWNER = /^owner\.[a-z0-9-]+@dastak\.local$/;

// Collections whose rows belong to one business, and the field that says which.
const LINKED = [
  ['services', 'company'], ['technicians', 'company'], ['inventories', 'company'],
  ['bookings', 'company'], ['payments', 'company'], ['reviews', 'company'],
  ['customers', 'company'], ['invoices', 'company'], ['chatmessages', 'company'],
  ['aiconversationstates', 'company'], ['aiknowledgeitems', 'company'], ['aiknowledgechunks', 'company'],
  ['aiknowledgegaps', 'company'], ['aiusages', 'company'], ['teaminvites', 'company'],
  ['supportrequests', 'company'], ['platforminvoices', 'company'], ['notifications', 'recipientCompany'],
];

async function main() {
  const apply = process.argv.includes('--yes');
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--production')) {
    throw new Error('Refusing to run against production without --production. A production database has no demo catalogue to remove.');
  }
  await connectDB();
  const db = mongoose.connection.db;

  const owners = await db.collection('users').find({ email: DEMO_OWNER, role: 'company' }, { projection: { _id: 1 } }).toArray();
  const candidates = await db.collection('companies').find({
    owner: { $in: owners.map((user) => user._id) },
    slug: { $nin: NAMED_DEMO },
    email: /@dastak\.local$/,
  }, { projection: { _id: 1, name: 1 } }).toArray();

  // Ledger rows are permanent records of real money; never orphan them.
  const withMoney = new Set((await Promise.all(['paymentledgers', 'payoutledgers'].map((name) => db.collection(name).distinct('company', { company: { $in: candidates.map((row) => row._id) } }))))
    .flat().map(String));
  const keptForMoney = candidates.filter((row) => withMoney.has(String(row._id)));
  const companies = candidates.filter((row) => !withMoney.has(String(row._id)));
  const ids = companies.map((row) => row._id);

  const existing = new Set((await db.listCollections().toArray()).map((row) => row.name));
  const plan = [];
  for (const [name, field] of LINKED) {
    if (!existing.has(name)) continue;
    // eslint-disable-next-line no-await-in-loop
    const count = await db.collection(name).countDocuments({ [field]: { $in: ids } });
    if (count) plan.push({ name, filter: { [field]: { $in: ids } }, count });
  }
  // Trust & quality decisions about those businesses (flags themselves are recomputed on each scan).
  if (existing.has('trustflags')) {
    const filter = { targetType: 'company', targetId: { $in: ids.map(String) } };
    const count = await db.collection('trustflags').countDocuments(filter);
    if (count) plan.push({ name: 'trustflags', filter, count });
  }
  // Owner and staff logins of those businesses (demo addresses only; real people are never removed).
  const userFilter = { company: { $in: ids }, email: /@dastak\.local$/, role: { $ne: 'super-admin' } };
  plan.push({ name: 'users', filter: userFilter, count: await db.collection('users').countDocuments(userFilter) });
  plan.push({ name: 'companies', filter: { _id: { $in: ids } }, count: ids.length });

  console.log(`${apply ? 'Removing' : 'Would remove'} ${ids.length} demo businesses:`);
  for (const row of plan) console.log(`  ${row.name.padEnd(22)} ${row.count}`);
  if (keptForMoney.length) console.log(`Kept because they have payment or payout records: ${keptForMoney.map((row) => row.name).join(', ')}`);
  if (process.env.SEED_CITY_CATALOGUE !== 'false') console.log('Note: set SEED_CITY_CATALOGUE=false in server/.env, or the next development start recreates the catalogue.');

  if (!apply) {
    console.log('Dry run only. Run `npm run demo:remove -- --yes` to delete.');
  } else {
    for (const row of plan) {
      // eslint-disable-next-line no-await-in-loop
      const { deletedCount } = await db.collection(row.name).deleteMany(row.filter);
      console.log(`  deleted ${deletedCount} from ${row.name}`);
    }
    console.log('Done. The shared-phone flags disappear from Trust & quality on its next scan.');
  }
  await mongoose.disconnect();
}

main().catch(async (error) => {
  console.error(error.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
