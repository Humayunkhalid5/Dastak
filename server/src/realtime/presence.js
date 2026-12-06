// Who has the company workspace open right now.
//
// Each company socket is a member with an expiry (~60 s) refreshed by the
// client's `presence:heartbeat` every 25 s. With Redis the set is shared by
// every API instance and the worker (sorted set scored by expiry); without
// Redis it lives in this process (the worker runs here too in that mode).
const { getRedis } = require('../config/redis');

const TTL_MS = 60_000;
const local = new Map(); // companyId -> Map(socketId -> expiresAt)
const key = (companyId) => `${process.env.QUEUE_PREFIX || 'dastak'}:presence:company:${companyId}`;

async function touch(companyId, socketId, now = Date.now()) {
  if (!companyId || !socketId) return;
  const redis = getRedis();
  if (redis) {
    await redis.multi().zadd(key(companyId), now + TTL_MS, socketId).pexpire(key(companyId), TTL_MS * 2).exec();
    return;
  }
  if (!local.has(String(companyId))) local.set(String(companyId), new Map());
  local.get(String(companyId)).set(socketId, now + TTL_MS);
}

async function leave(companyId, socketId) {
  if (!companyId || !socketId) return;
  const redis = getRedis();
  if (redis) {
    await redis.zrem(key(companyId), socketId);
    return;
  }
  local.get(String(companyId))?.delete(socketId);
}

/** Number of live workspace connections for the company. */
async function onlineCount(companyId, now = Date.now()) {
  if (!companyId) return 0;
  const redis = getRedis();
  if (redis) {
    await redis.zremrangebyscore(key(companyId), 0, now);
    return redis.zcard(key(companyId));
  }
  const sockets = local.get(String(companyId));
  if (!sockets) return 0;
  sockets.forEach((expiresAt, socketId) => { if (expiresAt <= now) sockets.delete(socketId); });
  return sockets.size;
}

function resetForTests() {
  local.clear();
}

module.exports = { TTL_MS, touch, leave, onlineCount, resetForTests };

// ---- staff typing (worker waits instead of answering over a human) --------
const typingLocal = new Map(); // bookingId -> until
const typingKey = (bookingId) => `${process.env.QUEUE_PREFIX || 'dastak'}:typing:${bookingId}`;
const TYPING_MS = 8000;

async function markTyping(bookingId, now = Date.now()) {
  if (!bookingId) return;
  const redis = getRedis();
  if (redis) await redis.set(typingKey(bookingId), '1', 'PX', TYPING_MS);
  else typingLocal.set(String(bookingId), now + TYPING_MS);
}

async function isStaffTyping(bookingId, now = Date.now()) {
  const redis = getRedis();
  if (redis) return Boolean(await redis.exists(typingKey(bookingId)));
  return (typingLocal.get(String(bookingId)) || 0) > now;
}

module.exports.markTyping = markTyping;
module.exports.isStaffTyping = isStaffTyping;
