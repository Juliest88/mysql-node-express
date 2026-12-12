import { rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';

import HttpException from '../utils/HttpException.utils.js';

const RATE_LIMIT_WINDOW_MS = 15 * 60_000;

class RedisRateLimitStore extends RedisStore {
  async increment(key) {
    try {
      return await super.increment(key);
    } catch (cause) {
      // Keep the store's NOSCRIPT recovery intact; map only final store failures.
      throw Object.assign(new HttpException(503, 'Service unavailable', undefined, { cause }), {
        code: 'REDIS_RATE_LIMIT_UNAVAILABLE',
      });
    }
  }
}

export function createRateLimiter({ limit, skip, prefix, redis, windowMs = RATE_LIMIT_WINDOW_MS }) {
  const store = redis
    ? new RedisRateLimitStore({
        prefix,
        sendCommand: (...args) => redis.sendCommand(args),
      })
    : undefined;

  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip,
    store,
    passOnStoreError: false,
  });
}
