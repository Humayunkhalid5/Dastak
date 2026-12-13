// Rule-based answers used when no language model is configured (no
// GROQ_API_KEY / AI_ENABLED=false) or the provider fails. They read the same
// company-scoped tools the AI agent uses (catalogue, hours, profile, the
// customer's bookings, the RAG knowledge base), pick the intent with simple
// keyword NLP in English and Roman Urdu, and answer the actual question
// instead of a fixed template. Nothing is invented: every fact comes from a tool.
const { detectLanguage } = require('../guardrails');
const catalogue = require('../chatAgent/tools/catalogue');
const profile = require('../chatAgent/tools/profile');
const bookings = require('../chatAgent/tools/bookings');
const knowledge = require('../chatAgent/tools/knowledge');

const INTENTS = [
  ['booking', /\b(my (order|booking)|order status|booking status|status|track|kab (tak|aaye|aye|pohnch)|kahan (hai|pohnch)|meri? (order|booking)|dst-[a-z0-9-]+|payment|paid|pay)\b/i],
  ['hours', /\b(timings?|time|hours?|open|close[ds]?|khul(a|ta|ti|e)|band|kab tak khul|subah|shaam|raat|sunday|friday|chutti|holiday)\b/i],
  ['delivery', /\b(deliver(y|ies)?|ship(ping)?|area|areas|location|address|kahan|where|city|pickup|pick up|ghar pe|home service|charges? for delivery)\b/i],
  ['stock', /\b(stock|in stock|mojood|maujood|dastiyab|left|bacha)\b/i],
  ['price', /\b(price|prices|rate|rates|cost|costs|charges?|fee|kitn[aei]|qeemat|keemat|paise|pkr|rs|rupees?|menu|list|services?|products?|offer|kya kya|available|milta|milti|milega|chahiye|need|want|book)\b/i],
];
const GREETING = /^\s*(hi+|hello+|hey+|hlo+|hy+|salam|salaam|assalam[ou] ?alaikum|aoa|asalam|good (morning|evening|afternoon))\b[\s!.?]*$/i;
const THANKS = /^\s*(thanks?|thank you|shukriya|shukria|jazak ?allah|ok+|okay|theek|thik)\b[\s!.?]*$/i;
const STOP = new Set('the a an is are was of for to in on at and or me my i you your we our please plz pls kya hai hain ka ki ke ko se me mein main mujhe aap ap kitna kitni kitne price rate cost charges what how much do does can is it this that wala wali chahiye bta batao bataein bataen tell about'.split(' '));

const pkr = (value) => `PKR ${Number(value || 0).toLocaleString('en-US')}`;
// Everyday words (English / Roman Urdu) mapped to the words catalogues use.
const SYNONYMS = {
  plumber: 'plumbing pipe', nalka: 'tap plumbing', pani: 'water', electrician: 'electrical wiring', bijli: 'electrical', wiring: 'electrical wiring',
  mechanic: 'engine service', safai: 'cleaning', cleaner: 'cleaning', painter: 'paint', carpenter: 'carpentry furniture', mistri: 'repair',
  khana: 'food', haircut: 'hair', makeup: 'makeup', doctor: 'consultation', tutor: 'tuition', teacher: 'tuition', courier: 'delivery parcel',
};
const keywords = (text) => String(text || '').toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((word) => word.length >= 2 && !STOP.has(word))
  .flatMap((word) => [word, ...(SYNONYMS[word] ? SYNONYMS[word].split(' ') : [])]).join(' ');

function detectIntent(question) {
  const text = String(question || '');
  if (GREETING.test(text)) return 'greeting';
  if (THANKS.test(text)) return 'thanks';
  const hit = INTENTS.find(([, pattern]) => pattern.test(text));
  return hit ? hit[0] : 'other';
}

const T = {
  en: {
    hello: (name, items) => `Hello! Welcome to ${name}. ${items ? `We offer ${items}. ` : ''}How can we help you?`,
    thanks: (name) => `You're welcome! Message ${name} any time if you need anything else.`,
    items: (list) => `Here is what we have:\n${list}`,
    noItem: (all) => (all ? `We couldn't find that exact item. Here is what we offer:\n${all}` : 'We could not find that item in our catalogue.'),
    hours: (today, next) => `Our timings: ${today}.${next ? ` We open next ${next}.` : ''}`,
    noHours: 'Our timings are not listed yet; the team will confirm.',
    delivery: (parts) => parts.join(' '),
    bookings: (list) => `Your bookings with us:\n${list}`,
    noBookings: 'We could not find a booking of yours with us yet.',
    stockYes: (name) => `${name} is in stock.`,
    stockNo: (name) => `${name} is out of stock right now.`,
    fromKb: (text) => text,
  },
  'roman-ur': {
    hello: (name, items) => `Assalam o alaikum! ${name} mein khush aamdeed. ${items ? `Hamari services: ${items}. ` : ''}Bataiye hum aap ki kya madad kar sakte hain?`,
    thanks: (name) => `Shukriya! Kuch aur chahiye ho to ${name} ko message kar dein.`,
    items: (list) => `Yeh rahi details:\n${list}`,
    noItem: (all) => (all ? `Yeh item exact nahi mila. Hamare paas yeh available hai:\n${all}` : 'Yeh item hamari list mein nahi mila.'),
    hours: (today, next) => `Hamari timings: ${today}.${next ? ` Hum agli dafa ${next} khulenge.` : ''}`,
    noHours: 'Timings abhi list nahi hain, team confirm kar degi.',
    delivery: (parts) => parts.join(' '),
    bookings: (list) => `Aap ki bookings:\n${list}`,
    noBookings: 'Aap ki koi booking abhi hamare paas nahi mili.',
    stockYes: (name) => `${name} stock mein mojood hai.`,
    stockNo: (name) => `${name} abhi stock mein nahi hai.`,
    fromKb: (text) => text,
  },
};

const normalize = (text) => String(text || '').toLowerCase();
/** Does a catalogue row really mention a word of the question (whole word, not "ac" inside "pack")? */
function mentions(row, query) {
  const text = normalize(`${row.name} ${row.category} ${row.description}`);
  return query.split(' ').some((word) => (word.length >= 3 ? text.includes(word) : new RegExp(`(^|[^\\p{L}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, 'u').test(text)));
}

const itemLine = (row) => `- ${row.name}${row.pricePKR !== undefined ? `: ${pkr(row.pricePKR)}${row.unit ? ` ${row.unit}` : ''}` : ''}`;

/**
 * Answer one customer question from company data.
 * Returns { text, intent, sources } or null when nothing in the data answers it.
 */
async function answerQuestion({ company, customerId = null, question, now = new Date() }) {
  const lang = detectLanguage(question) === 'roman-ur' ? 'roman-ur' : 'en';
  const t = T[lang];
  const ctx = { company, customerId, now, sources: [], groundedNumbers: new Set() };
  const intent = detectIntent(question);
  const list = async (query, max = 5) => (await catalogue.searchCatalogue.handler(ctx, { query, maxResults: max })).results;
  const done = (text) => (text ? { text: text.trim(), intent, sources: ctx.sources } : null);

  if (intent === 'greeting') {
    const top = await list('', 3);
    return done(t.hello(company.name, top.map((row) => row.name).join(', ')));
  }
  if (intent === 'thanks') return done(t.thanks(company.name));

  if (intent === 'booking' && customerId && company.aiSettings?.permissions?.shareBookingStatus !== false) {
    const { bookings: rows } = await bookings.getMyBookings.handler(ctx, {});
    const ref = String(question).toUpperCase().match(/\bDST-[A-Z0-9-]+\b/)?.[0];
    const picked = (ref ? rows.filter((row) => row.reference === ref) : rows).slice(0, 3);
    if (!picked.length) return done(t.noBookings);
    return done(t.bookings(picked.map((row) => `- ${row.reference}: ${row.item}, ${row.status}${row.payment ? ` (${row.payment.meaning})` : ''}`).join('\n')));
  }

  if (intent === 'hours') {
    const hours = await profile.getBusinessHours.handler(ctx);
    if (!hours.hoursConfigured) return done(t.noHours);
    const today = hours.week.map((row) => `${row.day.slice(0, 3)} ${row.hours}`).join(', ');
    return done(t.hours(today, hours.nextOpening));
  }

  if (intent === 'delivery') {
    const info = await profile.getCompanyProfile.handler(ctx);
    const parts = [
      `${info.name} (${info.city}).`,
      info.areas.length ? (lang === 'en' ? `Areas we serve: ${info.areas.join(', ')}.` : `Hum in areas mein service dete hain: ${info.areas.join(', ')}.`) : '',
      info.fulfillment.length ? (lang === 'en' ? `Options: ${info.fulfillment.map((row) => row.label).join(', ')}.` : `Tareeqa: ${info.fulfillment.map((row) => row.label).join(', ')}.`) : '',
      info.deliveryFeePKR !== undefined ? (info.deliveryFeePKR > 0 ? `Delivery fee: ${pkr(info.deliveryFeePKR)}.` : (lang === 'en' ? 'Delivery is free.' : 'Delivery free hai.')) : '',
    ].filter(Boolean);
    return done(t.delivery(parts));
  }

  const query = keywords(question);
  if (intent === 'stock' && company.aiSettings?.permissions?.shareStock !== false && query) {
    const { results } = await catalogue.checkStock.handler(ctx, { query });
    if (results.length) return done(results.slice(0, 3).map((row) => (row.inStock ? t.stockYes(row.name) : t.stockNo(row.name))).join(' '));
  }

  // Price / service questions, and anything naming an item: search the catalogue.
  const matches = query ? (await list(query, 5)).filter((row) => mentions(row, query)) : [];
  if (matches.length) return done(t.items(matches.map(itemLine).join('\n')));

  // FAQs, policies and documents (RAG over the company's knowledge base).
  if (query) {
    try {
      const { results } = await knowledge.searchKnowledge.handler(ctx, { query: question });
      // Only the business's own FAQs/policies/documents, and only a passage that shares a word with the question.
      const words = query.split(' ').filter((word) => word.length >= 3);
      const best = results.find((row) => row.type !== 'platform' && row.type !== 'service' && words.some((word) => normalize(row.text).includes(word)));
      if (best) return done(t.fromKb(best.text.replace(/^Q:.*\nA:\s*/s, '').slice(0, 600)));
    } catch {
      // Knowledge base unavailable (e.g. embeddings model not downloaded): fall through.
    }
  }

  if (intent === 'price') {
    const all = await list('', 6);
    return done(t.noItem(all.map(itemLine).join('\n')));
  }
  return null;
}

module.exports = { answerQuestion, detectIntent };
