// Phase 5.7: every English UI string has an Urdu translation, and placeholders match.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const load = (code) => require(path.join(__dirname, `../../client/src/i18n/${code}.json`));
const flatten = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) => (typeof value === 'object' ? flatten(value, `${prefix}${key}.`) : [[`${prefix}${key}`, value]]));

test('Urdu covers every English key with the same {{placeholders}}', () => {
  const en = Object.fromEntries(flatten(load('en')));
  const ur = Object.fromEntries(flatten(load('ur')));
  assert.deepEqual(Object.keys(ur).sort(), Object.keys(en).sort());
  for (const [key, value] of Object.entries(en)) {
    const holes = (text) => (String(text).match(/\{\{\w+\}\}/g) || []).sort();
    assert.deepEqual(holes(ur[key]), holes(value), key);
    assert.ok(String(ur[key]).trim(), `${key} is empty in Urdu`);
  }
});
