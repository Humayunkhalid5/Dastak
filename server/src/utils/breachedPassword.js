// Rejects passwords that appear in known data breaches, using the free Have I
// Been Pwned "range" API (no key, no account). Only the first 5 characters of
// the password's SHA-1 hash leave the server (k-anonymity); the password itself
// and the full hash never do. If the service is slow or unreachable the check
// is skipped, so sign-up never breaks because of it.
// PASSWORD_BREACH_CHECK=off turns it off (tests and offline development).
const crypto = require('crypto');
const { passwordProblem } = require('./credentials');

const API = process.env.PASSWORD_BREACH_API || 'https://api.pwnedpasswords.com/range/';
const TIMEOUT_MS = 2500;
const cache = new Map(); // hash prefix -> { at, body }
const CACHE_MS = 60 * 60 * 1000;

const enabled = () => !['off', 'false', '0'].includes(String(process.env.PASSWORD_BREACH_CHECK || 'on').toLowerCase());

/** Times the password was seen in breaches, or null when unknown (check off or service unreachable). */
async function breachCount(password) {
  if (!enabled() || typeof password !== 'string' || !password) return null;
  const hash = crypto.createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  let body = cache.get(prefix)?.at > Date.now() - CACHE_MS ? cache.get(prefix).body : null;
  if (body == null) {
    try {
      const response = await fetch(`${API}${prefix}`, { headers: { 'Add-Padding': 'true', 'User-Agent': 'dastak-password-check' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!response.ok) return null;
      body = await response.text();
      cache.set(prefix, { at: Date.now(), body });
    } catch {
      return null;
    }
  }
  for (const line of body.split('\n')) {
    const [rest, count] = line.trim().split(':');
    if (rest === suffix) return Number(count) || 0;
  }
  return 0;
}

/** The full password policy for setting a password: the shared rules, then the breach list. */
async function newPasswordProblem(password, context) {
  const problem = passwordProblem(password, context);
  if (problem) return problem;
  const seen = await breachCount(password);
  if (seen > 0) return 'This password has appeared in a data breach. Choose a different one';
  return null;
}

module.exports = { breachCount, newPasswordProblem };
