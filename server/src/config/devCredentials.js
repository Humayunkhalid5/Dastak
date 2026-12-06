// Development sign-in details for the seeded demo accounts.
//
// No password is written in source code. Each value comes from server/.env
// (which git ignores). When a password is not set there, a random one is
// generated once and kept in server/.runtime/dev-credentials.json, which git
// also ignores, so every developer gets their own private demo passwords.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const runtimeDir = path.resolve(__dirname, '../../.runtime');
const credentialsPath = path.join(runtimeDir, 'dev-credentials.json');

const randomPassword = () => `Dk-${crypto.randomBytes(9).toString('base64url')}!7a`;

function readStored() {
  try {
    return JSON.parse(fs.readFileSync(credentialsPath, 'utf8'));
  } catch {
    return {};
  }
}

let cached;

function getDevCredentials() {
  if (cached) return cached;
  const stored = readStored();
  const generated = [];
  const pick = (envName, storedKey) => {
    const fromEnv = String(process.env[envName] || '').trim();
    if (fromEnv) return fromEnv;
    if (!stored[storedKey]) {
      stored[storedKey] = randomPassword();
      generated.push(storedKey);
    }
    return stored[storedKey];
  };

  cached = {
    customerEmail: String(process.env.DEMO_CUSTOMER_EMAIL || 'customer@dastak.local').trim().toLowerCase(),
    customerPassword: pick('DEMO_CUSTOMER_PASSWORD', 'customerPassword'),
    companyEmail: String(process.env.DEMO_COMPANY_EMAIL || 'company@dastak.local').trim().toLowerCase(),
    // Also used for every seeded business owner (owner.<slug>@dastak.local).
    companyPassword: pick('DEMO_COMPANY_PASSWORD', 'companyPassword'),
    generated,
  };

  if (generated.length) {
    fs.mkdirSync(runtimeDir, { recursive: true });
    fs.writeFileSync(credentialsPath, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
  }
  return cached;
}

module.exports = { getDevCredentials, credentialsPath };
