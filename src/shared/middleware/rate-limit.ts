import type {
  Options,
  RateLimitRequestHandler,
  ValueDeterminingMiddleware,
} from 'express-rate-limit';
import { rateLimit } from 'express-rate-limit';
import type { RedisReply } from 'rate-limit-redis';
import { RedisStore } from 'rate-limit-redis';

import { REDIS_RATE_LIMIT_UNAVAILABLE } from '../errors/infrastructure-error.ts';
import HttpException from '../utils/HttpException.utils.ts';
import type { RedisClient } from './rate-limit.types.ts';

interface RateLimiterOptions {
  limit: number | ValueDeterminingMiddleware<number>;
  keyGenerator?: Options['keyGenerator'];
  identifier?: Options['identifier'];
  skip?: Options['skip'];
  prefix?: string;
  redis?: RedisClient | null;
  windowMs?: number;
}

type StoreOptions = Pick<RateLimiterOptions, 'prefix' | 'redis'>;

const RATE_LIMIT_WINDOW_MS = 15 * 60_000;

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
 * Creates an Express rate-limiting middleware backed by Redis (or in-memory fallback).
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
