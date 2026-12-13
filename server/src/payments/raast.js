// Free Raast / wallet payments: dynamic EMVCo QR codes and bank-alert parsing.
//
// Pakistan's Raast, JazzCash and Easypaisa QR codes follow the EMVCo
// merchant-presented QR standard: a string of tag-length-value fields ending in
// a CRC16 checksum (tag 63). A "dynamic" QR carries the amount (tag 54), so the
// customer's banking app fills in the exact figure. No payment gateway, no fees.
// Wallet "receive money" QRs (Easypaisa, JazzCash, bank apps) use the shorter
// Raast P2P layout instead: IBAN in tag 04, amount in 05, CRC in tag 10.
const QRCode = require('qrcode');

/** EMVCo CRC16-CCITT (False): poly 0x1021, init 0xFFFF. */
function crc16(payload) {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i += 1) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j += 1) crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const tlv = (tag, value) => `${tag}${String(value.length).padStart(2, '0')}${value}`;

/** Split a payload into its top-level [tag, value] pairs (throws on a malformed string). */
function parseTlv(payload) {
  const fields = [];
  let index = 0;
  while (index < payload.length) {
    const tag = payload.slice(index, index + 2);
    const length = Number(payload.slice(index + 2, index + 4));
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(length)) throw new Error('Malformed EMVCo payload');
    const value = payload.slice(index + 4, index + 4 + length);
    if (value.length !== length) throw new Error('Malformed EMVCo payload');
    fields.push([tag, value]);
    index += 4 + length;
  }
  return fields;
}

/**
 * A stand-in static QR for development, built from MERCHANT_RAAST_ID and
 * MERCHANT_ACCOUNT_TITLE. Real banking apps will not accept it: put the decoded
 * text of your own Raast QR in STATIC_RAAST_QR_PAYLOAD before going live.
 */
function demoStaticPayload(env = process.env) {
  const raastId = String(env.MERCHANT_RAAST_ID || '03000000000').replace(/\D/g, '').slice(0, 20) || '03000000000';
  const title = String(env.MERCHANT_ACCOUNT_TITLE || 'DASTAK DEMO').toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 25) || 'DASTAK DEMO';
  const body = tlv('00', '01') + tlv('01', '11') + tlv('26', tlv('00', 'PK.RAAST') + tlv('01', raastId))
    + tlv('52', '0000') + tlv('53', '586') + tlv('58', 'PK') + tlv('59', title) + tlv('60', 'LAHORE');
  return `${body}6304${crc16(`${body}6304`)}`;
}

/** A real Pakistani IBAN: PK + 2 check digits + 4-letter bank code + 16 digits, passing the ISO 13616 mod-97 check. */
function validIban(value) {
  const iban = String(value || '').replace(/\s/g, '').toUpperCase();
  if (!/^PK\d{2}[A-Z]{4}\d{16}$/.test(iban)) return null;
  const digits = `${iban.slice(4)}${iban.slice(0, 4)}`.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
  let remainder = 0;
  for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  return remainder === 1 ? iban : null;
}

/**
 * A static Raast P2P "receive money" QR for an IBAN, in the same layout the
 * Easypaisa / bank apps print: 00=02, 01=11 (static), 02=00, 04=IBAN, 10=CRC.
 */
function p2pFromIban(iban) {
  const body = `${tlv('00', '02')}${tlv('01', '11')}${tlv('02', '00')}${tlv('04', iban)}1004`;
  return `${body}${crc16(body)}`;
}

/**
 * The QR customers scan, in order of preference: the decoded text of your own
 * Raast QR (STATIC_RAAST_QR_PAYLOAD), else a Raast QR built from a real
 * MERCHANT_IBAN, else a test QR that banking apps will not accept.
 */
function staticPayload(env = process.env) {
  const configured = String(env.STATIC_RAAST_QR_PAYLOAD || '').trim();
  if (configured) return { payload: configured, demo: false };
  const iban = validIban(env.MERCHANT_IBAN);
  if (iban) return { payload: p2pFromIban(iban), demo: false };
  return { payload: demoStaticPayload(env), demo: true };
}

/** Raast person-to-person QR (what Easypaisa, JazzCash and bank apps show for "receive money"): tag 00 = "02". */
const isP2P = (text) => /^000202/.test(String(text || '').trim());

/** DDMMYYYYHHMM in Pakistan time (UTC+5, no daylight saving), for the P2P expiry tag 07. */
function pktStamp(date) {
  const d = new Date(new Date(date).getTime() + 5 * 3600_000);
  const two = (n) => String(n).padStart(2, '0');
  return `${two(d.getUTCDate())}${two(d.getUTCMonth() + 1)}${d.getUTCFullYear()}${two(d.getUTCHours())}${two(d.getUTCMinutes())}`;
}

/**
 * Raast P2P QR with an amount: 00=02, 01=12 (dynamic), 02, 03 (bank), 04 (IBAN),
 * 05 amount, 06 note, 07 expiry, then 10 = CRC16 over everything before it
 * including "1004". Unknown tags from the original are kept in order.
 */
function dynamicP2P(text, value, { expiresAt } = {}) {
  const withoutCrc = /1004[0-9A-Fa-f]{4}$/.test(text) ? text.slice(0, -8) : text;
  const fields = parseTlv(withoutCrc)
    .filter(([tag]) => !['05', '07', '10'].includes(tag))
    .map(([tag, field]) => (tag === '01' ? [tag, '12'] : [tag, field]));
  if (!fields.some(([tag, field]) => tag === '04' && /^PK\d{2}[A-Z]{4}\d{16}$/.test(field))) throw new Error('This Raast QR has no IBAN (tag 04)');
  const extra = [['05', value.toFixed(2)]];
  if (expiresAt) extra.push(['07', pktStamp(expiresAt)]);
  const at = fields.findIndex(([tag]) => tag > '05');
  fields.splice(at === -1 ? fields.length : at, 0, ...extra);
  const body = `${fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([tag, field]) => tlv(tag, field)).join('')}1004`;
  return `${body}${crc16(body)}`;
}

/** The IBAN inside a Raast P2P QR, if it is one. */
function p2pIban(text) {
  if (!isP2P(text)) return null;
  try { return (parseTlv(String(text).trim().replace(/1004[0-9A-Fa-f]{4}$/, '')).find(([tag]) => tag === '04') || [])[1] || null; } catch { return null; }
}

/**
 * Turn a static QR into a dynamic one for `amount` (PKR, 2 decimals). Raast P2P
 * QRs get tags 05 (amount) and 07 (expiry); EMVCo merchant QRs get the steps below:
 * point-of-initiation 11 -> 12, any old tag 54 removed, new tag 54 added, CRC recalculated.
 */
function dynamicPayload(staticQr, amount, options = {}) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) throw new Error('Amount must be greater than zero');
  const text = String(staticQr || '').trim();
  if (isP2P(text)) return dynamicP2P(text, value, options);
  const withoutCrc = /6304[0-9A-Fa-f]{4}$/.test(text) ? text.slice(0, -8) : text;
  const fields = parseTlv(withoutCrc)
    .filter(([tag]) => tag !== '54')
    .map(([tag, field]) => (tag === '01' && field === '11' ? [tag, '12'] : [tag, field]));
  const amountText = value.toFixed(2);
  // EMVCo orders fields by tag; tag 54 sits after 53 (currency).
  const at = fields.findIndex(([tag]) => tag > '54');
  fields.splice(at === -1 ? fields.length : at, 0, ['54', amountText]);
  const body = `${fields.map(([tag, field]) => tlv(tag, field)).join('')}6304`;
  return `${body}${crc16(body)}`;
}

async function qrImage(payload) {
  return QRCode.toDataURL(payload, { errorCorrectionLevel: 'M', margin: 1, width: 320, color: { dark: '#1F365DFF', light: '#FFFFFFFF' } });
}

const CHANNELS = [
  ['JAZZCASH', /jazz\s*cash/i],
  ['EASYPAISA', /easy\s*paisa/i],
  ['RAAST', /raast/i],
  ['BANK_IBFT', /ibft|inter\s*bank|funds?\s+transfer|bank/i],
];

/**
 * Read a bank / wallet alert. Returns the amount, TID, sender, channel and
 * whether the wording is a credit (money in), not a debit, failure or promotion.
 */
function parseTranscript(text) {
  const transcript = String(text || '').slice(0, 2000);
  const amountMatch = transcript.match(/(?:Rs\.?|PKR)\s*([\d,]+(?:\.\d{1,2})?)/i);
  const tidMatch = transcript.match(/\b(?:TID|Trx\.?\s*ID|Txn\.?\s*ID|Transaction\s*ID|Ref(?:erence)?(?:\s*No\.?)?)\s*[:#.]?\s*([A-Za-z0-9-]{5,40})/i);
  const senderMatch = transcript.match(/\bfrom\s+(.+?)(?=\s+(?:via|through|on|in|at|ref|tid)\b|[.,;]|$)/i);
  const credit = /\b(received|credited|deposited|transferred to your (?:\w+\s+)?(?:account|wallet))\b/i.test(transcript);
  const negative = /\b(debited|sent to|paid to|failed|unsuccessful|declined|reversed|offer|win|prize|cashback|discount|promo)\b/i.test(transcript);
  return {
    amount: amountMatch ? Math.round(Number(amountMatch[1].replace(/,/g, '')) * 100) / 100 : null,
    tid: tidMatch ? tidMatch[1].toUpperCase() : null,
    senderInfo: senderMatch ? senderMatch[1].trim().slice(0, 120) : null,
    channel: (CHANNELS.find(([, pattern]) => pattern.test(transcript)) || ['UNKNOWN'])[0],
    isCredit: credit && !negative,
  };
}

module.exports = { crc16, parseTlv, demoStaticPayload, validIban, p2pFromIban, staticPayload, dynamicPayload, isP2P, p2pIban, pktStamp, qrImage, parseTranscript };
