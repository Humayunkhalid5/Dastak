// Write server/database/schema.json: the structure of every Dastak collection
// (fields, types, required, enums, references and indexes) generated from the
// Mongoose models. It holds no records and no credentials, so it is safe to
// commit. Re-run after changing a model:
//
//   npm --prefix server run db:schema

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const modelsDir = path.resolve(__dirname, '../models');
const outFile = path.resolve(__dirname, '../../database/schema.json');

function describePath(schemaType) {
  const options = schemaType.options || {};
  const field = { type: schemaType.instance };
  if (schemaType.instance === 'Array' && schemaType.caster) field.items = schemaType.caster.instance || 'Embedded';
  if (options.required) field.required = true;
  if (options.unique) field.unique = true;
  if (schemaType.enumValues?.length) field.enum = schemaType.enumValues;
  if (options.ref || schemaType.caster?.options?.ref) field.ref = options.ref || schemaType.caster.options.ref;
  if (options.default !== undefined && typeof options.default !== 'function') field.default = options.default;
  if (options.maxlength) field.maxlength = options.maxlength;
  if (options.min !== undefined) field.min = options.min;
  if (options.max !== undefined) field.max = options.max;
  if (options.select === false) field.hiddenByDefault = true;
  return field;
}

function describeSchema(schema) {
  const fields = {};
  schema.eachPath((name, schemaType) => {
    if (name === '__v') return;
    if (schemaType.schema && schemaType.instance !== 'Array') {
      fields[name] = { type: 'Embedded', fields: describeSchema(schemaType.schema) };
      return;
    }
    if (schemaType.schema) {
      fields[name] = { type: 'Array', items: 'Embedded', fields: describeSchema(schemaType.schema) };
      return;
    }
    fields[name] = describePath(schemaType);
  });
  return fields;
}

const collections = {};
for (const file of fs.readdirSync(modelsDir).filter((name) => name.endsWith('.js')).sort()) {
  const Model = require(path.join(modelsDir, file));
  collections[Model.collection.collectionName] = {
    model: Model.modelName,
    timestamps: Boolean(Model.schema.options.timestamps),
    fields: describeSchema(Model.schema),
    indexes: Model.schema.indexes().map(([keys, options]) => ({ keys, ...(options.unique ? { unique: true } : {}), ...(options.sparse ? { sparse: true } : {}) })),
  };
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, `${JSON.stringify({
  database: 'dastak',
  generatedFrom: 'server/src/models',
  note: 'Structure only. No records or credentials. Create a database from it with: npm --prefix server run db:setup',
  collections,
}, null, 2)}\n`);
console.log(`Wrote ${Object.keys(collections).length} collections to ${path.relative(process.cwd(), outFile)}`);
mongoose.disconnect();
