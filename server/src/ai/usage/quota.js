// Monthly AI message quota per company.
//
// Counted per AI reply (feature chat_reply). With Redis the counter is an
// INCR key that expires after the month; without Redis it is counted from
// AiUsage in MongoDB. Phase 5 replaces the single default limit with plans.
const AiUsage = require('../../models/AiUsage');
const { getRedis } = require('../../config/redis');
const { getAiConfig } = require('../config');
const { planFor } = require('../../config/plans');
const { emitTo } = require('../../realtime/emit');

const COUNTED_FEATURES = ['chat_reply'];

function monthKey(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
}

function monthStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

const redisKey = (companyId, now) => `${process.env.QUEUE_PREFIX || 'dastak'}:quota:${companyId}:${monthKey(now)}`;

function limitFor(company) {
  if (!company) return getAiConfig().monthlyMessageQuota;
  return planFor(company).aiReplies;
}

async function usedThisMonth(companyId, now = new Date()) {
  const redis = getRedis();
  if (redis && redis.status === 'ready') {
    const value = await redis.get(redisKey(companyId, now));
    if (value !== null) return Number(value);
  }
  const used = await AiUsage.countDocuments({ company: companyId, feature: { $in: COUNTED_FEATURES }, status: 'ok', createdAt: { $gte: monthStart(now) } });
  if (redis && redis.status === 'ready') await redis.set(redisKey(companyId, now), used, 'EX', 40 * 86400, 'NX');
  return used;
}

async function monthlyUsage(companyId, company = null, now = new Date()) {
  const [used, tokens] = await Promise.all([
    usedThisMonth(companyId, now),
    AiUsage.aggregate([
      { $match: { company: companyId, createdAt: { $gte: monthStart(now) } } },
      { $group: { _id: null, inputTokens: { $sum: '$inputTokens' }, outputTokens: { $sum: '$outputTokens' }, calls: { $sum: 1 } } },
    ]),
  ]);
  const limit = limitFor(company);
  return { month: monthKey(now), used, limit, remaining: Math.max(0, limit - used), calls: tokens[0]?.calls || 0, inputTokens: tokens[0]?.inputTokens || 0, outputTokens: tokens[0]?.outputTokens || 0 };
}

async function hasQuota(companyId, company = null, now = new Date()) {
  return (await usedThisMonth(companyId, now)) < limitFor(company);
}

/** Count one AI reply; warns the company at 80% and 100%. */
async function countReply(companyId, company = null, now = new Date()) {
  const redis = getRedis();
  let used;
  if (redis && redis.status === 'ready') {
    await usedThisMonth(companyId, now); // seeds the key from MongoDB if missing
    used = await redis.incr(redisKey(companyId, now));
  } else {
    used = (await usedThisMonth(companyId, now)) + 1; // AiUsage row is written by the caller
  }
  const limit = limitFor(company);
  if (used === Math.ceil(limit * 0.8) || used >= limit) {
    emitTo(`company:${companyId}`, 'ai:quota', { used, limit, state: used >= limit ? 'exceeded' : 'warning' });
  }
  return used;
}

module.exports = { monthKey, monthStart, usedThisMonth, monthlyUsage, hasQuota, countReply, limitFor };
