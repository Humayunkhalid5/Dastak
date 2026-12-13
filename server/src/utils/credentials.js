// One policy for every place an email, password or person/business name is
// set: sign-up, sign-in, team invites, profile edits, password changes and the
// Super Admin console. The client mirrors these rules (client/src/utils/credentials.js)
// so people see the problem before submitting, but the server is the authority.
//
// Passwords follow NIST SP 800-63B: length first, a blocklist of common and
// guessable passwords, no reuse of the account's own email or name. A light
// composition rule (letters plus a number or symbol) is kept because the
// business asked for it.

const PASSWORD_MIN = 10;
const PASSWORD_MAX = 128;
const PASSPHRASE_MIN = 16; // from this length a passphrase of plain words is fine, like modern sites

// Common passwords and the words people build them from, Pakistan included.
// Checked against the whole password and its "core" (leetspeak undone,
// leading/trailing digits and symbols removed), so "P@ssw0rd123!" and "@123"
// style passwords are rejected too.
const COMMON = new Set(`
password passw0rd pass word secret admin administrator root user login welcome hello letmein access master
qwerty qwertyuiop asdf asdfgh asdfghjkl zxcvbnm azerty iloveyou love lover princess sunshine shadow dragon monkey
football cricket baseball soccer superman batman starwars pokemon michael jordan charlie freedom whatever trustno1
abc abcd abcdef abcdefg abcdefgh abc123 qwe123 test tester testing guest default changeme dastak fleetos
pakistan pakistani lahore karachi islamabad rawalpindi peshawar quetta multan faisalabad punjab sindh
allah bismillah mashallah inshallah subhanallah alhamdulillah muhammad mohammad ahmed ali khan hussain fatima
ayesha zainab hassan hamza usman bilal imran umar omar
`.trim().split(/\s+/));

const SEQUENCES = ['01234567890', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

function deLeet(value) {
  return value.replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't');
}

function isSequential(value) {
  const lower = value.toLowerCase();
  if (lower.length < 4) return false;
  return SEQUENCES.some((sequence) => sequence.includes(lower) || [...sequence].reverse().join('').includes(lower));
}

/** Returns an error message, or null when the password is acceptable. */
function passwordProblem(password, { email = '', name = '' } = {}) {
  if (typeof password !== 'string') return 'Enter a password';
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters for your password`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters for your password`;
  if (/^\s|\s$/.test(password)) return 'Your password cannot start or end with a space';
  if ([...password].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return 'Your password contains characters that cannot be typed';
  if (password.length < PASSPHRASE_MIN && (!/\p{L}/u.test(password) || !/[\p{N}\p{P}\p{S}]/u.test(password))) return 'Use letters together with at least one number or symbol';
  if (/(.)\1{3,}/u.test(password)) return 'Avoid repeating the same character four or more times';
  const lower = password.toLowerCase();
  // "Lahore@2024" → "lahore", "P@ssw0rd123!" → "p@ssw0rd" → "password"
  const base = lower.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
  const core = deLeet(base);
  const letters = core.replace(/[^a-z]/g, '');
  const common = 'This password is too common. Choose something less predictable';
  if ([lower, base, core, letters].some((candidate) => COMMON.has(candidate))) return common;
  // A common word with only a little added around it ("mypakistan1", "qwerty_lahore").
  for (const word of COMMON) {
    if (word.length >= 5 && core.includes(word) && core.length - word.length <= 3) return common;
  }
  // Only common words glued together ("Welcome2Dastak!", "adminlahore").
  let rest = letters;
  for (const word of [...COMMON].filter((entry) => entry.length >= 4).sort((a, b) => b.length - a.length)) rest = rest.split(word).join('');
  if (letters.length && rest.length < 4) return common;
  const digits = lower.replace(/\D/g, '');
  if (isSequential(lower) || isSequential(core) || isSequential(lower.replace(/[^a-z0-9]/g, ''))
    || (digits.length >= 6 && isSequential(digits) && letters.length <= 3)) return 'Avoid keyboard or number sequences like 12345 or qwerty';
  // Keyboard rows with a few extras ("qwerty12345", "asdfgh!!")
  if (SEQUENCES.slice(2).some((row) => [...Array(row.length - 3).keys()].some((start) => letters.includes(row.slice(start, start + 5)))) && letters.length <= 8) return 'Avoid keyboard or number sequences like 12345 or qwerty';
  if ([...new Set(lower)].length < 5) return 'Use more different characters in your password';
  const local = String(email || '').toLowerCase().split('@')[0].replace(/[^a-z0-9]/g, '');
  if (local.length >= 4 && lower.replace(/[^a-z0-9]/g, '').includes(local)) return 'Your password cannot contain your email address';
  const nameParts = String(name || '').toLowerCase().split(/[^\p{L}]+/u).filter((part) => part.length >= 4);
  if (nameParts.some((part) => lower.includes(part))) return 'Your password cannot contain your name';
  return null;
}

// Practical email check: one @, a dotted domain with a real-looking TLD, no
// spaces, quotes, angle brackets or consecutive dots. Max lengths per RFC 5321.
const EMAIL = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** Lower-cased, trimmed email, or null when it is not a valid address. */
function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254 || email.split('@')[0].length > 64) return null;
  return EMAIL.test(email) ? email : null;
}

/**
 * A person's name: letters in any script (Urdu included), spaces and . ' -
 * At least two letters; no digits, @, links or markup.
 */
function personNameProblem(value, label = 'Name') {
  if (typeof value !== 'string') return `${label} is required`;
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2) return `${label} must be at least 2 characters`;
  if (name.length > 80) return `${label} must be at most 80 characters`;
  if (!/^[\p{L}\p{M}]+( [\p{L}\p{M}]+)*$/u.test(name)) return `${label} can only contain letters and spaces`;
  if ((name.match(/\p{L}/gu) || []).length < 2) return `${label} must contain at least two letters`;
  return null;
}

/** A business name: letters, numbers and common punctuation, at least two letters, no markup or @. */
function businessNameProblem(value, label = 'Business name') {
  if (typeof value !== 'string') return `${label} is required`;
  const name = value.trim().replace(/\s+/g, ' ');
  if (name.length < 2) return `${label} must be at least 2 characters`;
  if (name.length > 120) return `${label} must be at most 120 characters`;
  if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'&()/+-]*$/u.test(name)) return `${label} can only contain letters, numbers, spaces and . , ' & ( ) / + -`;
  if ((name.match(/\p{L}/gu) || []).length < 2) return `${label} must contain at least two letters`;
  return null;
}

const cleanName = (value) => String(value).trim().replace(/\s+/g, ' ');

/** Pakistani mobile or landline, stored as typed; empty is allowed where the field is optional. */
function phoneProblem(value, { required = false } = {}) {
  if (value === undefined || value === null || value === '') return required ? 'Phone number is required' : null;
  if (typeof value !== 'string') return 'Enter a valid phone number';
  // Exactly 11 digits and nothing else, like 03001234567 (the business's rule).
  if (!/^0\d{10}$/.test(value.trim())) return 'Enter an 11-digit phone number using digits only, for example 03001234567';
  return null;
}

/** Turns what people type or paste ("+92 300-1234567", "0300 1234567") into the 11-digit form, digits only. */
function normalizePhoneInput(value) {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.startsWith('92') && digits.length >= 12) digits = `0${digits.slice(2)}`;
  return digits.slice(0, 11);
}

/**
 * A phone field on a form that may hold a number saved before the 11-digit
 * rule: the old number may be sent back unchanged, anything new must pass.
 */
function changedPhoneProblem(value, original, { required = false } = {}) {
  if (value !== undefined && value === original && value !== '') return null;
  return phoneProblem(value, { required });
}

/** An email field; empty is allowed unless it is required. */
function emailProblem(value, { required = false, label = 'Email' } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return required ? `${label} is required` : null;
  if (typeof value !== 'string' || !normalizeEmail(value)) return `Enter a valid ${label.toLowerCase()} address, like name@example.com`;
  return null;
}

/** Free text with a length limit; empty is allowed unless it is required. */
function textProblem(value, { label = 'This field', required = false, min = 0, max = 200 } = {}) {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return required ? `${label} is required` : null;
  if (typeof value !== 'string') return `${label} has an invalid format`;
  const length = value.trim().length;
  if (length < min) return `${label} must be at least ${min} characters`;
  if (length > max) return `${label} must be at most ${max.toLocaleString('en-US')} characters`;
  return null;
}

/** A product, service, category or unit name: any script, digits and common punctuation; at least two letters; no markup, @ or links. */
function itemNameProblem(value, { label = 'Name', required = true, min = 2, max = 120 } = {}) {
  const basic = textProblem(value, { label, required, min, max });
  if (basic || typeof value !== 'string' || !value.trim()) return basic;
  const text = value.trim();
  if (/[<>{}@\\`$|^~]|https?:|www\./i.test(text)) return `${label} cannot contain links, @ or symbols like < > { }`;
  if ((text.match(/\p{L}/gu) || []).length < 2) return `${label} must contain at least two letters`;
  return null;
}

/** Longer free text such as a description: a length limit and no HTML tags. */
function plainTextProblem(value, options = {}) {
  const basic = textProblem(value, options);
  if (basic || typeof value !== 'string') return basic;
  return /<\/?[a-z!][^>]*>/i.test(value) ? `${options.label || 'This field'} cannot contain HTML tags` : null;
}

/** A number typed into a form (string or number), inside [min, max]. */
function numberProblem(value, { label = 'This number', required = true, min = 0, max = 1e9, integer = false } = {}) {
  if (value === undefined || value === null || value === '') return required ? `${label} is required` : null;
  const number = typeof value === 'number' ? value : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
  if (!Number.isFinite(number)) return `${label} must be a number`;
  if (integer && !Number.isInteger(number)) return `${label} must be a whole number`;
  if (number < min) return `${label} must be at least ${min.toLocaleString('en-US')}`;
  if (number > max) return `${label} must be at most ${max.toLocaleString('en-US')}`;
  return null;
}

/** The first problem in a list of checks, or null. */
const firstProblem = (...problems) => problems.find(Boolean) || null;

// New sign-ups (customers, businesses, team members) and their own password
// changes, as the business asked: at least 8 characters with an uppercase
// letter, a lowercase letter and a special character. The fuller rules above
// still apply to the Super Admin.
const SIGNUP_PASSWORD_MIN = 8;
const SIGNUP_PASSWORD_HINT = `At least ${SIGNUP_PASSWORD_MIN} characters, with an uppercase letter, a lowercase letter and a special character (like ! @ # $).`;

/** Returns an error message, or null when a sign-up password is acceptable. */
function signupPasswordProblem(password) {
  if (typeof password !== 'string' || !password.length) return 'Enter a password';
  if (password.length < SIGNUP_PASSWORD_MIN) return `Use at least ${SIGNUP_PASSWORD_MIN} characters for your password`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters for your password`;
  if (!/\p{Lu}/u.test(password)) return 'Add at least one uppercase letter (A-Z)';
  if (!/\p{Ll}/u.test(password)) return 'Add at least one lowercase letter (a-z)';
  if (!/[^\p{L}\p{N}\s]/u.test(password)) return 'Add at least one special character, like ! @ # $';
  return null;
}

module.exports = { passwordProblem, normalizePhoneInput, changedPhoneProblem, emailProblem, textProblem, itemNameProblem, plainTextProblem, numberProblem, firstProblem, signupPasswordProblem, SIGNUP_PASSWORD_MIN, SIGNUP_PASSWORD_HINT, normalizeEmail, personNameProblem, businessNameProblem, phoneProblem, cleanName, PASSWORD_MIN, PASSWORD_MAX, PASSPHRASE_MIN };
