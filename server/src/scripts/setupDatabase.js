// Create a fresh Dastak database for a new developer or collaborator.
//
//   npm --prefix server run db:setup                 schema + demo catalogue
//   npm --prefix server run db:setup -- --schema-only  collections and indexes only
//
// What it does, against MONGODB_URI from server/.env (default
// mongodb://127.0.0.1:27017/dastak):
//   1. Creates every collection defined in server/src/models with its indexes
//      and validation-ready structure (the "schema").
//   2. Unless --schema-only, seeds the public demo catalogue: 246 Pakistan
//      cities, demo businesses, services, staff and stock.
//   3. Creates the Super Admin from SUPER_ADMIN_EMAIL / SUPER_ADMIN_PASSWORD in
//      server/.env, or a random private password in server/.runtime.
//
// Nothing here contains real people's data or passwords. Every login is read
// from your own git-ignored server/.env, so each collaborator gets their own.
// Safe to re-run: existing records are kept and missing ones are added.

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('../config/db');

const modelsDir = path.resolve(__dirname, '../models');

function loadModels() {
  return fs.readdirSync(modelsDir)
    .filter((file) => file.endsWith('.js'))
    .sort()
    .map((file) => require(path.join(modelsDir, file)));
}

async function createSchema(models) {
  for (const Model of models) {
    await Model.createCollection().catch((error) => {
      if (error.codeName !== 'NamespaceExists') throw error;
    });
    await Model.syncIndexes();
    const indexes = await Model.collection.indexes();
    console.log(`  ${Model.collection.collectionName.padEnd(16)} ${indexes.length} indexes`);
  }
}

async function main() {
  const schemaOnly = process.argv.includes('--schema-only');
  await connectDB();
  const models = loadModels();
  console.log(`Creating ${models.length} collections in "${mongoose.connection.name}"...`);
  await createSchema(models);

  if (schemaOnly) {
    console.log('Schema ready. Skipped demo data (--schema-only).');
  } else {
    console.log('Seeding the demo catalogue and accounts (this can take a minute)...');
    const bootstrap = require('../data/bootstrap');
    await bootstrap();
  }

  const counts = {};
  for (const Model of models) counts[Model.collection.collectionName] = await Model.estimatedDocumentCount();
  console.table(counts);
  console.log('Database ready. Start the app with: npm run dev');
}

main()
  .catch((error) => {
    console.error(`Database setup failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
