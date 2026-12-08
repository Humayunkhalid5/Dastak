// Creates (or updates) the owner's single payment-exempt test account.
//
//   npm run seed:exempt
//
// Details come from server/.env (EXEMPT_ACCOUNT_NAME / _EMAIL / _PHONE /
// _PASSWORD). If no password is set, a strong one is generated and written to
// server/.env (git-ignored), never printed to logs or committed. Only this one
// account is ever exempt: the flag is removed from every other account.
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const connectDB = require('../config/db');
const User = require('../models/User');
const { hashPassword } = require('../utils/passwords');
const { passwordProblem } = require('../utils/credentials');

const ENV_FILE = path.resolve(__dirname, '../../.env');

function appendEnv(name, value) {
  const current = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const line = `${name}=${value}`;
  const next = new RegExp(`^${name}=.*$`, 'm').test(current)
    ? current.replace(new RegExp(`^${name}=.*$`, 'm'), line)
    : `${current.replace(/\s*$/, '')}\n${line}\n`;
  fs.writeFileSync(ENV_FILE, next);
}

async function main() {
  const name = String(process.env.EXEMPT_ACCOUNT_NAME || 'Humayun Khalid').trim();
  const email = String(process.env.EXEMPT_ACCOUNT_EMAIL || '').trim().toLowerCase();
  const phone = String(process.env.EXEMPT_ACCOUNT_PHONE || '').trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) throw new Error('Set EXEMPT_ACCOUNT_EMAIL in server/.env');
  let password = String(process.env.EXEMPT_ACCOUNT_PASSWORD || '');
  if (!password) {
    password = `Dastak-Test-${crypto.randomBytes(5).toString('hex')}!`;
    appendEnv('EXEMPT_ACCOUNT_PASSWORD', password);
  }
  const weak = passwordProblem(password, { email, name });
  if (weak) throw new Error(`EXEMPT_ACCOUNT_PASSWORD: ${weak}`);

  const connection = await connectDB();
  try {
    let user = await User.findOne({ email });
    if (user && user.role !== 'customer') throw new Error(`${email} is already a ${user.role} account; use another email for the test customer`);
    if (!user) user = new User({ email, role: 'customer' });
    user.name = name;
    user.phone = phone;
    // Placeholders the owner can change on the Profile page.
    user.address = user.address || 'House 1, Street 1, Gulberg III';
    user.city = user.city || 'Lahore';
    user.password = await hashPassword(password);
    user.status = 'active';
    user.paymentExempt = true;
    user.sessionVersion = Number(user.sessionVersion || 0) + 1;
    await user.save();
    const cleared = await User.updateMany({ _id: { $ne: user._id }, paymentExempt: true }, { $set: { paymentExempt: false } });
    console.log(`Payment-exempt test account ready: ${user.email} (${user.name}). Password is in server/.env as EXEMPT_ACCOUNT_PASSWORD.${cleared.modifiedCount ? ` Removed the exemption from ${cleared.modifiedCount} other account(s).` : ''}`);
  } finally {
    await connection.close();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
