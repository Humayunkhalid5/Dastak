// One-time move of a local development database from the old FleetOS name to
// Dastak.
//
//   node src/scripts/migrateFleetosToDastak.js
//
// 1. Copies every collection (documents and indexes) from the old database
//    (default mongodb://127.0.0.1:27017/fleetos) into the new one (default
//    mongodb://127.0.0.1:27017/dastak), but only when the new one is empty.
//    The old database is never changed, so it stays as a backup.
// 2. Rewrites the old brand inside the new copy: demo emails
//    (@fleetos.local -> @dastak.local), the three renamed demo slugs, booking
//    references (FOS- -> DST-) and a few seeded display strings.
//
// Safe to re-run: the rename step only touches values that still carry the
// old names.

require('dotenv').config();
const { MongoClient } = require('mongodb');
const bcrypt = require('bcryptjs');
const { getDevCredentials } = require('../config/devCredentials');

const SOURCE = String(process.env.SOURCE_MONGODB_URI || 'mongodb://127.0.0.1:27017/fleetos').trim();
const TARGET = String(process.env.TARGET_MONGODB_URI || 'mongodb://127.0.0.1:27017/dastak').trim();

const SLUGS = [
  ['pak-fleet-mobility', 'lahore-home-solutions-main'],
  ['karachi-fleet-care', 'karachi-product-hub-main'],
  ['quetta-fleet-support', 'quetta-digital-retail-main'],
];
const COMPANY_EMAILS = [
  ['hello@karachifleetcare.pk', 'hello@karachiproducthub.pk'],
  ['care@quettafleet.pk', 'care@quettadigital.pk'],
];

// Aggregation-pipeline update that applies string replacements to one field.
function replaceField(field, pairs) {
  let expr = `$${field}`;
  for (const [find, replacement] of pairs) expr = { $replaceAll: { input: expr, find, replacement } };
  return [{ $set: { [field]: expr } }];
}

async function copyDatabase(sourceDb, targetDb) {
  const collections = (await sourceDb.listCollections().toArray()).filter((c) => !c.name.startsWith('system.'));
  let total = 0;
  for (const { name } of collections) {
    const docs = await sourceDb.collection(name).find().toArray();
    if (docs.length) await targetDb.collection(name).insertMany(docs, { ordered: false });
    else await targetDb.createCollection(name);
    const indexes = (await sourceDb.collection(name).indexes()).filter((index) => index.name !== '_id_');
    for (const { v, ns, ...index } of indexes) {
      const { key, ...options } = index;
      await targetDb.collection(name).createIndex(key, options);
    }
    total += docs.length;
    console.log(`  copied ${name}: ${docs.length}`);
  }
  console.log(`Copied ${total} documents in ${collections.length} collections.`);
}

async function rename(db) {
  const emailPairs = [
    ...SLUGS.map(([from, to]) => [`owner.${from}@`, `owner.${to}@`]),
    ...SLUGS.map(([from, to]) => [`${from}@`, `${to}@`]),
    ['@fleetos.local', '@dastak.local'],
  ];
  const steps = [
    ['users', 'email', { email: /fleet/i }, emailPairs],
    ['users', 'name', { name: /FleetOS/ }, [['FleetOS', 'Dastak']]],
    ['customers', 'email', { email: /fleetos/ }, emailPairs],
    ['invoices', 'customerEmail', { customerEmail: /fleetos/ }, emailPairs],
    ['bookings', 'customerEmail', { customerEmail: /fleetos/ }, emailPairs],
    ['companies', 'email', { email: /fleet/i }, [...emailPairs, ...COMPANY_EMAILS]],
    ['companies', 'slug', { slug: { $in: SLUGS.map(([from]) => from) } }, SLUGS],
    ['bookings', 'reference', { reference: /^FOS-/ }, [['FOS-', 'DST-']]],
    ['bookings', 'tracking.vehicleLabel', { 'tracking.vehicleLabel': /FleetOS/ }, [['FleetOS', 'Dastak']]],
    ['notifications', 'referenceId', { referenceId: /FOS-/ }, [['FOS-', 'DST-']]],
    ['notifications', 'title', { title: /FOS-/ }, [['FOS-', 'DST-']]],
    ['notifications', 'message', { message: /FOS-/ }, [['FOS-', 'DST-']]],
    ['reviews', 'comment', { comment: /Pak Fleet Mobility/ }, [['Pak Fleet Mobility', 'Lahore Home Solutions']]],
  ];
  for (const [collection, field, filter, pairs] of steps) {
    const result = await db.collection(collection).updateMany(filter, replaceField(field, pairs));
    console.log(`  ${collection}.${field}: ${result.modifiedCount} updated`);
  }
  // Seeded business owners kept the old shared demo password and startup only
  // refreshes the main demo company, so give them the current demo password
  // (DEMO_COMPANY_PASSWORD in server/.env, or the generated one).
  const ownerHash = await bcrypt.hash(getDevCredentials().companyPassword, 10);
  const owners = await db.collection('users').updateMany(
    { role: 'company', email: /^owner\..+@dastak\.local$/ },
    { $set: { password: ownerHash } },
  );
  console.log(`  demo owner passwords: ${owners.modifiedCount} set to the demo company password`);
}

async function main() {
  if (SOURCE === TARGET) throw new Error('Source and target are the same database.');
  const source = new MongoClient(SOURCE, { serverSelectionTimeoutMS: 10000 });
  const target = new MongoClient(TARGET, { serverSelectionTimeoutMS: 10000 });
  await source.connect();
  await target.connect();
  try {
    const sourceDb = source.db();
    const targetDb = target.db();
    const existing = await targetDb.listCollections().toArray();
    if (existing.length) {
      console.log(`"${targetDb.databaseName}" already has data; skipping the copy.`);
    } else {
      console.log(`Copying "${sourceDb.databaseName}" to "${targetDb.databaseName}" (the source is not changed)...`);
      await copyDatabase(sourceDb, targetDb);
    }
    console.log('Renaming FleetOS values in the new database...');
    await rename(targetDb);
    console.log('Done.');
  } finally {
    await source.close();
    await target.close();
  }
}

main().catch((error) => {
  console.error(`Migration failed: ${error.message}`);
  process.exit(1);
});
