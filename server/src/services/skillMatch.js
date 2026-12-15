// Smart Dispatch skill detection, built from each company's own details.
//
// 1. detectNeeds(): reads the booking (service name, category and description from
//    the company's catalogue, every item, the customer's notes) and finds which of
//    THIS company's skills the job needs. The vocabulary is the skills and roles of
//    the company's own technicians, so a plumbing company and an IT company each get
//    their own words. A small synonym table links everyday words ("router", "leak",
//    "camera") to the skill names technicians usually carry.
// 2. matchTechnician(): how well one technician covers those needs, plus how often
//    they have already finished this same service for the company.
// Pure functions apart from the caller passing data in.

// Everyday words -> skill families. Each family lists the words that mean it.
const FAMILIES = [
  ['networking', ['network', 'networking', 'wifi', 'wi-fi', 'router', 'lan', 'internet', 'ethernet', 'extender', 'modem', 'cabling', 'switch']],
  ['it support', ['it support', 'computer', 'pc', 'desktop', 'laptop', 'printer', 'software', 'windows', 'virus', 'data recovery', 'server']],
  ['security', ['security', 'cctv', 'camera', 'cameras', 'dvr', 'nvr', 'alarm', 'lock', 'locks', 'smart lock', 'door lock', 'access control', 'fingerprint']],
  ['electrical', ['electric', 'electrical', 'electrician', 'wiring', 'wire', 'socket', 'switchboard', 'breaker', 'fuse', 'ups', 'inverter', 'solar', 'light', 'lights', 'fan', 'power supply']],
  ['plumbing', ['plumbing', 'plumber', 'pipe', 'pipes', 'leak', 'leakage', 'tap', 'drain', 'geyser', 'water tank', 'bathroom', 'toilet', 'sink', 'motor pump']],
  ['hvac', ['ac', 'a/c', 'air conditioner', 'air conditioning', 'hvac', 'cooling', 'gas refill', 'split', 'inverter ac', 'chiller', 'refrigerator', 'fridge']],
  ['carpentry', ['carpenter', 'carpentry', 'wood', 'furniture', 'wooden door', 'cabinet', 'wardrobe', 'polish']],
  ['painting', ['paint', 'painting', 'painter', 'wall', 'distemper', 'waterproofing']],
  ['cleaning', ['clean', 'cleaning', 'deep clean', 'sofa', 'carpet', 'pest', 'fumigation', 'sanitize']],
  ['appliance repair', ['appliance', 'washing machine', 'microwave', 'oven', 'stove', 'dishwasher']],
  ['automotive', ['car', 'vehicle', 'engine', 'oil change', 'tyre', 'tire', 'brake', 'battery', 'bike', 'mechanic', 'tuning']],
  ['mobile repair', ['mobile', 'phone', 'smartphone', 'screen', 'iphone', 'android', 'tablet']],
];

const norm = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9/+\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
const STOP = new Set(['and', 'the', 'for', 'with', 'service', 'services', 'repair', 'visit', 'setup', 'install', 'installation', 'specialist', 'technician', 'senior', 'junior', 'lead', 'field', 'engineer', 'expert', 'job', 'a', 'of', 'to', 'in', 'on', 'my', 'need']);
const tokens = (value) => norm(value).split(/[\s/]+/).map((word) => word.replace(/^-+|-+$/g, '')).filter((word) => word.length > 1 && !STOP.has(word));

/** Does `text` (normalised, padded with spaces) mention `phrase` as whole words? */
const mentions = (text, phrase) => {
  const p = norm(phrase);
  return p.length > 1 && ` ${text} `.includes(` ${p} `);
};

/** Skill families a piece of text points at. */
function familiesIn(text) {
  const t = norm(text);
  return FAMILIES.filter(([, words]) => words.some((word) => mentions(t, word))).map(([family]) => family);
}

/** Two skill labels mean the same thing: same words, one inside the other, or the same family. */
function sameSkill(a, b) {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return false;
  if (x === y || mentions(x, y) || mentions(y, x)) return true;
  const fx = familiesIn(x); const fy = familiesIn(y);
  return fx.some((family) => fy.includes(family));
}

/** All the text that describes what this booking needs. */
function bookingText(booking, service) {
  const items = Array.isArray(booking.items) ? booking.items : [];
  return [
    booking.serviceSnapshot?.name, booking.serviceSnapshot?.category,
    service?.name, service?.category, service?.description,
    ...items.flatMap((item) => [item.name, item.category, item.details]),
    booking.notes,
  ].filter(Boolean).join(' . ');
}

/**
 * Skills this job needs, in this company's own words.
 * technicians: the company's technicians (their skills and roles are the vocabulary).
 * Returns { needs: ['Wi-Fi', 'Networking'], families: ['networking'], source: 'skills' | 'category' | 'none' }.
 */
function detectNeeds(booking, { service = null, technicians = [] } = {}) {
  const text = bookingText(booking, service);
  const t = norm(text);
  const vocabulary = [...new Set(technicians.flatMap((tech) => (tech.skills || []).map((skill) => String(skill).trim()).filter(Boolean)))];
  const families = familiesIn(text);
  // A company skill is needed when the booking names it, or names a word from its family.
  const needs = vocabulary.filter((skill) => mentions(t, skill) || tokens(skill).some((word) => word.length > 3 && mentions(t, word)) || familiesIn(skill).some((family) => families.includes(family)));
  if (needs.length) return { needs, families, source: 'skills' };
  const category = booking.serviceSnapshot?.category || service?.category || '';
  if (category) return { needs: [category], families, source: 'category' };
  return { needs: [], families, source: 'none' };
}

/**
 * How well one technician fits. pastJobs = jobs of this same service they already completed here.
 * Returns { score 0-100, fit: 'strong' | 'partial' | 'none' | 'unknown', matched, missing, roleMatch }.
 */
function matchTechnician(technician, detected, { pastJobs = 0 } = {}) {
  const skills = (technician.skills || []).map(String);
  const role = String(technician.role || '');
  const needs = detected?.needs || [];
  const history = Math.min(10, pastJobs * 2); // up to +10 for doing this exact job before
  if (!needs.length) {
    return { score: Math.min(100, 70 + history), fit: 'unknown', matched: [], missing: [], roleMatch: false };
  }
  const matched = needs.filter((need) => skills.some((skill) => sameSkill(skill, need)));
  const missing = needs.filter((need) => !matched.includes(need));
  const roleMatch = needs.some((need) => sameSkill(role, need)) || (detected.families || []).some((family) => familiesIn(role).includes(family));
  const coverage = matched.length / needs.length;
  let score;
  if (coverage > 0) score = 60 + Math.round(coverage * 35) + (roleMatch ? 5 : 0);
  else if (roleMatch) score = 55;
  else score = 15;
  score = Math.min(100, score + history);
  const fit = coverage >= 0.5 || (coverage > 0 && roleMatch) ? 'strong' : coverage > 0 || roleMatch ? 'partial' : 'none';
  return { score, fit, matched, missing, roleMatch };
}

module.exports = { detectNeeds, matchTechnician, sameSkill, familiesIn, bookingText };
