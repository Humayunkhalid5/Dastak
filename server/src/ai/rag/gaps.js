// Knowledge gaps: questions the assistant could not answer from the
// knowledge base. Grouped by a normalized form so repeats add up.
const AiKnowledgeGap = require('../../models/AiKnowledgeGap');
const { normalizeText } = require('./embeddings');

const STOP = new Set(['the', 'a', 'an', 'is', 'are', 'do', 'you', 'your', 'i', 'me', 'my', 'can', 'what', 'how', 'kya', 'hai', 'hain', 'ka', 'ki', 'ke', 'ap', 'aap', 'bhai', 'please', 'plz']);

function normalizeQuestion(text) {
  return normalizeText(text).split(' ').filter((word) => word.length > 1 && !STOP.has(word)).sort().slice(0, 12).join(' ');
}

async function recordGap({ companyId, question, bookingId }) {
  const text = String(question || '').trim().slice(0, 500);
  if (!text) return null;
  const normalized = normalizeQuestion(text);
  if (!normalized) return null;
  return AiKnowledgeGap.findOneAndUpdate(
    { company: companyId, normalized, status: 'open' },
    { $inc: { count: 1 }, $set: { lastAskedAt: new Date() }, $setOnInsert: { question: text }, ...(bookingId ? { $addToSet: { bookings: bookingId } } : {}) },
    { upsert: true, new: true },
  );
}

module.exports = { recordGap, normalizeQuestion };
