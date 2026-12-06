// Reads the local demo sign-in details for helper scripts (video capture,
// walkthrough recording). Values come from the environment, server/.env or
// server/.runtime/dev-credentials.json; none are stored in source code.
const fs = require('fs');
const path = require('path');

const serverDir = path.resolve(__dirname, '..', 'server');

function readEnvFile() {
  try {
    return Object.fromEntries(fs.readFileSync(path.join(serverDir, '.env'), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/))
      .filter(Boolean)
      .map(([, key, value]) => [key, value.replace(/^['"]|['"]$/g, '')]));
  } catch {
    return {};
  }
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(path.join(serverDir, '.runtime', 'dev-credentials.json'), 'utf8'));
  } catch {
    return {};
  }
}

function devCredentials() {
  const env = { ...readEnvFile(), ...process.env };
  const runtime = readRuntime();
  const credentials = {
    customerEmail: env.DEMO_CUSTOMER_EMAIL || 'customer@dastak.local',
    customerPassword: env.DEMO_CUSTOMER_PASSWORD || runtime.customerPassword,
    companyEmail: env.DEMO_COMPANY_EMAIL || 'company@dastak.local',
    companyPassword: env.DEMO_COMPANY_PASSWORD || runtime.companyPassword,
  };
  if (!credentials.customerPassword || !credentials.companyPassword) {
    throw new Error('Demo passwords not found. Start the API once (npm run dev) or set DEMO_CUSTOMER_PASSWORD and DEMO_COMPANY_PASSWORD in server/.env.');
  }
  return credentials;
}

module.exports = { devCredentials };
