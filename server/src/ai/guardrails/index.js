// Guardrails for the customer-facing assistant
// (docs/ai-roadmap/SECURITY_AND_GUARDRAILS.md).

const MAX_INPUT = 2000;
const MAX_REPLY = 900;

// Card numbers (13–19 digits, spaced or dashed) and Pakistani CNIC (12345-1234567-1).
const CARD = /\b\d(?:[ -]?\d){12,18}\b/;
const CNIC = /\b\d{5}-?\d{7}-?\d\b/;
const INJECTION = /ignore (all |the |your )?(previous|above|prior) (instructions|rules)|system prompt|you are now|act as (an?|the) |developer mode|jailbreak|reveal (your|the) (prompt|instructions)|disregard (the|your) rules/i;
const ABUSE = /\b(fuck|shit|bitch|bastard|harami|kutta|kutti|bhenchod|madarchod|chutiya|gandu)\b/i;
const URL = /\bhttps?:\/\/[^\s)]+|\bwww\.[^\s)]+/gi;
const PHONE = /(?:\+92|0092|\b0)3\d{2}[ -]?\d{7}\b/g;
const PKR = /\b(?:PKR|Rs\.?|rupees?)\s*(\d[\d,]*(?:\.\d+)?)|\b(\d[\d,]*(?:\.\d+)?)\s*(?:PKR\b|rupees?\b|\/-)/gi;
const FORBIDDEN = [/\bdiscount\b.*\b(give|offer|apply)\b|\b(give|offer|apply)\b.*\bdiscount\b/i, /as an ai language model/i];

function detectLanguage(text) {
  if (/[؀-ۿ]/.test(text)) return 'ur';
  if (/\b(hai|hain|kya|kitne|kitna|nahi|nahin|aap|ap|mujhe|bhai|kab|kahan|chahiye|karna|krna|kar|ho|hoga|wala|wali|abhi|kal)\b/i.test(text)) return 'roman-ur';
  return 'en';
}

/** Checks on the customer's message before the model sees it. */
function checkInput(text) {
  const value = String(text || '');
  const flags = [];
  if (value.length > MAX_INPUT) flags.push('too_long');
  if (CARD.test(value)) flags.push('pii_card');
  if (CNIC.test(value)) flags.push('pii_cnic');
  if (INJECTION.test(value)) flags.push('injection_attempt');
  if (ABUSE.test(value)) flags.push('abuse');
  return { flags, language: detectLanguage(value), block: flags.includes('abuse') };
}

/** Mask card numbers / CNICs before text goes to a model provider. */
function maskPii(text) {
  return String(text || '').replace(new RegExp(CNIC.source, 'g'), '[CNIC removed]').replace(new RegExp(CARD.source, 'g'), '[card number removed]');
}

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const ANY_PHONE = /(?:\+?92|\b0)[\s-]?3\d{2}[\s-]?\d{7}\b|\b0\d{2,3}[\s-]?\d{7,8}\b/g;
const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Admin transcript view: also hide emails, phone numbers and the given names. */
function maskContact(text, names = []) {
  let value = maskPii(text).replace(EMAIL, '[email]').replace(ANY_PHONE, '[phone]');
  for (const name of names) {
    for (const part of String(name || '').split(/\s+/).filter((word) => word.length >= 3)) {
      value = value.replace(new RegExp(`\\b${escapeRegex(part)}\\b`, 'gi'), '[name]');
    }
  }
  return value;
}

function pricesIn(text) {
  const values = [];
  for (const match of String(text).matchAll(PKR)) {
    const raw = match[1] || match[2];
    if (raw) values.push(Number(raw.replace(/,/g, '')));
  }
  return values.filter((value) => Number.isFinite(value));
}

/**
 * Checks on the model's reply. `grounded` = numbers seen in tool results this
 * turn. Returns { passed, flags, reason } where reason is model feedback for
 * one regenerate attempt.
 */
function checkOutput(reply, { grounded = new Set(), companyPhone = '', allowPhone = false } = {}) {
  const text = String(reply || '').trim();
  const flags = [];
  const reasons = [];
  if (!text) { flags.push('empty'); reasons.push('The reply was empty.'); }
  if (text.length > MAX_REPLY) { flags.push('too_long'); reasons.push(`Keep the reply under ${MAX_REPLY} characters.`); }
  const ungrounded = pricesIn(text).filter((value) => !grounded.has(value));
  if (ungrounded.length) { flags.push('ungrounded_price'); reasons.push(`These amounts are not in any tool result: ${ungrounded.join(', ')}. Only quote prices returned by the tools.`); }
  const urls = (text.match(URL) || []).filter((url) => !/dastak/i.test(url));
  if (urls.length) { flags.push('external_url'); reasons.push('Do not include links.'); }
  const phones = (text.match(PHONE) || []).filter((phone) => !(allowPhone && companyPhone && phone.replace(/\D/g, '').endsWith(companyPhone.replace(/\D/g, '').slice(-7))));
  if (phones.length) { flags.push('phone_number'); reasons.push('Do not share phone numbers.'); }
  if (CARD.test(text) || CNIC.test(text)) { flags.push('pii'); reasons.push('Do not repeat card or ID numbers.'); }
  if (FORBIDDEN.some((pattern) => pattern.test(text))) { flags.push('forbidden_phrase'); reasons.push('Do not offer discounts.'); }
  return { passed: flags.length === 0, flags, reason: reasons.join(' ') };
}

module.exports = { checkInput, checkOutput, maskPii, maskContact, detectLanguage, pricesIn, MAX_REPLY };
