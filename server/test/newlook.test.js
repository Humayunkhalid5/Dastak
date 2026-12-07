// 2026-12-07: backup model chain, passphrases, breached-password check, Urdu
// phrase dictionary and the new brand assets.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

test('backup models: each one is tried in order once a daily limit is hit', async () => {
  const llm = require('../src/ai/llm');
  const { getAiConfig } = require('../src/ai/config');
  const env = { AI_ENABLED: 'true', AI_PROVIDER: 'groq', GROQ_API_KEY: 'x', AI_BACKUP_MODEL: 'model-b, model-c ,model-b' };
  assert.deepEqual(getAiConfig(env).backupModels, ['model-b', 'model-c']);
  assert.deepEqual(getAiConfig({ AI_BACKUP_MODEL: 'none' }).backupModels, []);
  assert.deepEqual(getAiConfig({}).backupModels, ['openai/gpt-oss-20b']);
  const asked = [];
  llm.setProvider('groq', {
    async generate({ model }) {
      asked.push(model);
      if (model === 'model-c') return { text: 'from c', model };
      return { rateLimited: true, dailyLimit: true, model };
    },
  });
  try {
    const result = await llm.generate({ feature: 'test', messages: [] }, env);
    assert.equal(result.text, 'from c');
    assert.equal(asked.length, 3);
    assert.deepEqual(asked.slice(1), ['model-b', 'model-c']);
  } finally {
    llm.setProvider('groq', null);
  }
});

test('passwords: 10+ characters, long passphrases allowed, common ones refused', () => {
  const { passwordProblem, PASSWORD_MIN, PASSPHRASE_MIN } = require('../src/utils/credentials');
  assert.equal(PASSWORD_MIN, 10);
  assert.equal(PASSPHRASE_MIN, 16);
  assert.match(passwordProblem('Ab1!short'), /at least 10/);
  assert.match(passwordProblem('onlylettershere'), /number or symbol/, '15 letters still need a number or symbol');
  assert.equal(passwordProblem('tea at four by the canal'), null, 'a passphrase needs no symbols');
  assert.match(passwordProblem('password123456789'), /too common/);
  assert.equal(passwordProblem('Lahore@2024xx'), null);
  // The browser copies follow the same rules.
  for (const file of ['../../client/src/utils/credentials.js', '../../admin/src/credentials.js']) {
    const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
    assert.match(source, /PASSPHRASE_MIN = 16/);
    assert.match(source, /password\.length < PASSPHRASE_MIN/);
  }
});

test('breached passwords are refused; only a 5-character hash prefix is sent', async () => {
  const password = 'Sunflower#Garden42';
  const hash = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.end(`${hash.slice(5)}:42\r\nABCDEF0123456789ABCDEF0123456789ABC:3`);
  });
  await new Promise((resolve) => server.listen(0, resolve));
  const before = { check: process.env.PASSWORD_BREACH_CHECK, api: process.env.PASSWORD_BREACH_API };
  process.env.PASSWORD_BREACH_CHECK = 'on';
  process.env.PASSWORD_BREACH_API = `http://127.0.0.1:${server.address().port}/range/`;
  delete require.cache[require.resolve('../src/utils/breachedPassword')];
  try {
    const { breachCount, newPasswordProblem } = require('../src/utils/breachedPassword');
    assert.equal(await breachCount(password), 42);
    assert.match(await newPasswordProblem(password, {}), /data breach/);
    assert.equal(await newPasswordProblem('Another#Garden42x', {}), null);
    assert.ok(seen.every((url) => /^\/range\/[0-9A-F]{5}$/.test(url)), 'only the hash prefix leaves the server');
    assert.ok(!seen.some((url) => url.includes(password)));
  } finally {
    server.close();
    process.env.PASSWORD_BREACH_CHECK = before.check;
    if (before.api === undefined) delete process.env.PASSWORD_BREACH_API; else process.env.PASSWORD_BREACH_API = before.api;
    delete require.cache[require.resolve('../src/utils/breachedPassword')];
  }
  // Unreachable service: sign-up is not blocked.
  process.env.PASSWORD_BREACH_CHECK = 'on';
  process.env.PASSWORD_BREACH_API = 'http://127.0.0.1:9/range/';
  try {
    const { breachCount } = require('../src/utils/breachedPassword');
    assert.equal(await breachCount('Whatever#Value99'), null);
  } finally {
    process.env.PASSWORD_BREACH_CHECK = before.check;
    delete process.env.PASSWORD_BREACH_API;
    delete require.cache[require.resolve('../src/utils/breachedPassword')];
  }
});

test('Urdu dictionary: Urdu values, same file in client and admin, confirmation words untouched', () => {
  const clientFile = path.join(__dirname, '../../client/src/i18n/ur-ui.json');
  const adminFile = path.join(__dirname, '../../admin/src/i18n/ur-ui.json');
  const words = JSON.parse(fs.readFileSync(clientFile, 'utf8'));
  assert.equal(fs.readFileSync(clientFile, 'utf8'), fs.readFileSync(adminFile, 'utf8'));
  assert.ok(Object.keys(words).length > 1400);
  for (const [english, urdu] of Object.entries(words)) {
    assert.equal(english, english.replace(/\s+/g, ' ').trim(), `key is normalised: ${english}`);
    if (!['English', 'View in English'].includes(english)) assert.match(urdu, /[؀-ۿ]/, `has Urdu: ${english}`);
  }
  for (const word of ['DELETE', 'ERASE']) assert.equal(words[word], undefined, `${word} must stay typeable`);
  assert.equal(words.Bookings, 'بکنگز');
  assert.equal(
    fs.readFileSync(path.join(__dirname, '../../client/src/i18n/domTranslate.js'), 'utf8').split('\n').slice(13).join('\n'),
    fs.readFileSync(path.join(__dirname, '../../admin/src/i18n/domTranslate.js'), 'utf8').split('\n').slice(13).join('\n'),
  );
});

test('brand: new mark and palette are in place', () => {
  const root = path.join(__dirname, '../..');
  const tokens = fs.readFileSync(path.join(root, 'client/src/styles/tokens.css'), 'utf8');
  for (const triplet of ['0 90 156', '31 54 93', '96 193 229', '160 224 239']) assert.ok(tokens.includes(triplet), triplet);
  for (const file of ['client/public/favicon.svg', 'admin/public/favicon.svg']) {
    const svg = fs.readFileSync(path.join(root, file), 'utf8');
    assert.match(svg, /#005A9C/);
    assert.doesNotMatch(svg, /<rect[^>]*fill="#(fff|FFF|ffffff|FFFFFF)"/, 'transparent background');
  }
  for (const file of ['client/public/logo-512.png', 'client/public/og-image.png', 'server/assets/dastak-mark.png']) assert.ok(fs.statSync(path.join(root, file)).size > 1000, file);
  const { brandEmail } = require('../src/utils/mailer');
  assert.match(brandEmail('<p>Hi</p>'), /logo-192\.png/);
  assert.match(brandEmail('<p>Hi</p>'), /#1F365D/);
});
