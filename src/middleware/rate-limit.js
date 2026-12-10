import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';

const RATE_LIMIT_WINDOW_MS = 15 * 60_000;

export function createRateLimiter({ limit, skip, prefix, redis, windowMs = RATE_LIMIT_WINDOW_MS }) {
  const store = redis
    ? new RedisStore({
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
