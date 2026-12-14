import type { RateLimitRequestHandler } from 'express-rate-limit';
import { rateLimit } from 'express-rate-limit';
import type { RedisReply } from 'rate-limit-redis';
import { RedisStore } from 'rate-limit-redis';

import { RATE_LIMIT_WINDOW_MS } from '../../constants/rate-limit.constants.ts';
import { REDIS_RATE_LIMIT_UNAVAILABLE } from '../../errors/infrastructure-error.ts';
import HttpException from '../../utils/http-exception.utils.ts';
import type { RateLimiterOptions, StoreOptions } from './rate-limit.types.ts';

/**
 * Wraps a final Redis store failure in a 503 HttpException for centralized error handling.
 */
function createStoreUnavailableError(cause: unknown): HttpException & { code: string } {
  return Object.assign(new HttpException(503, 'Service unavailable', undefined, { cause }), {
    code: REDIS_RATE_LIMIT_UNAVAILABLE,
  });
}

class RedisRateLimitStore extends RedisStore {
  async increment(key: string): ReturnType<RedisStore['increment']> {
    try {
      return await super.increment(key);
    } catch (cause) {
      // Keep the store's NOSCRIPT recovery intact; map only final store failures.
      throw createStoreUnavailableError(cause);
    }
  }
}

/**
 * Creates a Redis-backed rate limit store when a Redis client is configured.
 */
function createStore({ prefix, redis }: StoreOptions): RedisRateLimitStore | undefined {
  if (!redis) {
    return undefined;
  }

  return new RedisRateLimitStore({
    prefix,
    sendCommand: (...args: string[]): Promise<RedisReply> =>
      redis.sendCommand(args) as Promise<RedisReply>,
  });
}

/**
 * Application-level rate limiting for standalone deployments.
 *
 * Future improvement: extract distributed rate limiting into an
 * independent API gateway, retaining application-specific limits
 * only where necessary.
 *
 * This is not a replacement for upstream DDoS protection.
 */
export function createRateLimiter({
  limit,
  keyGenerator,
  identifier,
  skip,
  prefix,
  redis,
  windowMs = RATE_LIMIT_WINDOW_MS,
}: RateLimiterOptions): RateLimitRequestHandler {
  return rateLimit({
    windowMs,
    limit,
    ...(keyGenerator && { keyGenerator }),
    ...(identifier && { identifier }),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip,
    store: createStore({ prefix, redis }),
    passOnStoreError: false,
    handler: (_req, _res, next) => next(new HttpException(429, 'Too many requests')),
  });
}
