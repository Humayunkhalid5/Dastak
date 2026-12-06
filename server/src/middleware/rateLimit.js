// Rate limiting on rate-limiter-flexible.
//
// With REDIS_URL the counters live in Redis, so limits survive restarts and
// are shared by every API instance. Without Redis (or while Redis is down)
// an in-memory limiter with the same limits is used.
//
// `failuresOnly` limiters count a request only when it is rejected (4xx), so
// correct sign-ins never use up the allowance and one person's typos cannot
// lock out other accounts that share the same IP (every local portal does).
const { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } = require('rate-limiter-flexible');
const { createRedisConnection, isRedisConfigured } = require('../config/redis');
const logger = require('../utils/logger');

let redisClient;
function limiterRedis() {
  if (!isRedisConfigured()) return null;
  if (!redisClient) redisClient = createRedisConnection({ purpose: 'rate-limit', failFast: true });
  return redisClient;
}

function createLimiter({ windowMs, max, scope }) {
  const options = { points: max, duration: Math.max(1, Math.ceil(windowMs / 1000)), keyPrefix: `dastak:rl:${scope}` };
  const memoryLimiter = new RateLimiterMemory(options);
  const storeClient = limiterRedis();
  if (!storeClient) return memoryLimiter;
  return new RateLimiterRedis({ ...options, storeClient, insuranceLimiter: memoryLimiter, rejectIfRedisNotReady: true });
}

function setHeaders(res, max, state) {
  if (!state) return;
  res.setHeader('RateLimit-Limit', max);
  res.setHeader('RateLimit-Remaining', Math.max(0, state.remainingPoints ?? max));
  res.setHeader('RateLimit-Reset', Math.ceil((Date.now() + (state.msBeforeNext || 0)) / 1000));
}

function reject(res, state, message) {
  const ms = state?.msBeforeNext || 60_000;
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  res.setHeader('Retry-After', Math.ceil(ms / 1000));
  return res.status(429).json({ message: `${message} Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` });
}

function rateLimit({ windowMs, max, scope, key = (req) => req.ip, failuresOnly = false, message = 'Too many requests; please try again shortly' }) {
  const limiter = createLimiter({ windowMs, max, scope });

  return async (req, res, next) => {
    const bucketKey = String(key(req) || 'anonymous');
    try {
      if (failuresOnly) {
        const state = await limiter.get(bucketKey);
        if (state && state.consumedPoints >= max) return reject(res, state, message);
        res.on('finish', () => {
          if (res.statusCode >= 400 && res.statusCode < 500 && res.statusCode !== 429) limiter.consume(bucketKey).catch(() => {});
        });
        setHeaders(res, max, state || { remainingPoints: max, msBeforeNext: windowMs });
        return next();
      }
      const state = await limiter.consume(bucketKey);
      setHeaders(res, max, state);
      return next();
    } catch (error) {
      if (error instanceof RateLimiterRes) {
        setHeaders(res, max, error);
        return reject(res, error, message);
      }
      // A limiter failure must never take the API down: fail open and log.
      logger.warn({ scope, err: error.message }, 'rate limiter error; allowing request');
      return next();
    }
  };
}

module.exports = { rateLimit };
