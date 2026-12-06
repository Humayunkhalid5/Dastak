// Shared Redis connections.
//
// Redis is optional. With no REDIS_URL the app keeps working on one process:
// queues run in memory, rate limits live in memory and Socket.IO uses its
// default adapter. Set REDIS_URL (local Docker or the free VM) to share all of
// that across processes and survive restarts.
const Redis = require('ioredis');
const logger = require('../utils/logger');

const connections = new Set();
let shared;

function redisUrl() {
  return String(process.env.REDIS_URL || '').trim();
}

function isRedisConfigured() {
  return Boolean(redisUrl());
}

/**
 * A new connection. BullMQ workers need `maxRetriesPerRequest: null`;
 * request-path users (rate limiter) prefer failing fast.
 */
function createRedisConnection({ purpose = 'general', failFast = false } = {}) {
  if (!isRedisConfigured()) return null;
  const client = new Redis(redisUrl(), {
    maxRetriesPerRequest: failFast ? 1 : null,
    enableOfflineQueue: !failFast,
    lazyConnect: false,
    connectionName: `dastak:${purpose}`,
  });
  client.on('error', (error) => logger.warn({ purpose, err: error.message }, 'redis connection error'));
  connections.add(client);
  return client;
}

/** The shared general-purpose client, or null when Redis is not configured. */
function getRedis() {
  if (!isRedisConfigured()) return null;
  if (!shared) shared = createRedisConnection({ purpose: 'shared' });
  return shared;
}

/** 'disabled' | 'ready' | 'connecting' | 'error' for /api/health. */
function redisStatus() {
  if (!isRedisConfigured()) return 'disabled';
  const client = getRedis();
  if (client.status === 'ready') return 'ready';
  if (['connecting', 'connect', 'reconnecting', 'wait'].includes(client.status)) return 'connecting';
  return 'error';
}

async function closeRedis() {
  await Promise.all([...connections].map((client) => client.quit().catch(() => client.disconnect())));
  connections.clear();
  shared = undefined;
}

module.exports = { isRedisConfigured, createRedisConnection, getRedis, redisStatus, closeRedis };
