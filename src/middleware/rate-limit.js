import { rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';

import HttpException from '../utils/HttpException.utils.js';

/**
 * @typedef {object} RedisClient
 * @property {(args: string[]) => Promise<unknown>} sendCommand
 */

/**
 * @typedef {object} RateLimiterOptions
 * @property {number | import('express-rate-limit').ValueDeterminingMiddleware<number>} limit
 * @property {import('express-rate-limit').Options['skip']} [skip]
 * @property {string} [prefix]
 * @property {RedisClient | null} [redis]
 * @property {number} [windowMs]
 */

const RATE_LIMIT_WINDOW_MS = 15 * 60_000;
const STORE_UNAVAILABLE_CODE = 'REDIS_RATE_LIMIT_UNAVAILABLE';

/**
 * Wraps a final Redis store failure in a 503 HttpException for centralized error handling.
 *
 * @param {unknown} cause
 * @returns {HttpException & { code: string }}
 */
function createStoreUnavailableError(cause) {
  return Object.assign(new HttpException(503, 'Service unavailable', undefined, { cause }), {
    code: STORE_UNAVAILABLE_CODE,
  });
}

class RedisRateLimitStore extends RedisStore {
  /**
   * @param {string} key
   * @returns {ReturnType<RedisStore['increment']>}
   */
  async increment(key) {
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
 *
 * @param {{ prefix?: string, redis?: RedisClient | null }} options
 * @returns {RedisRateLimitStore | undefined}
 */
function createStore({ prefix, redis }) {
  if (!redis) {
    return undefined;
  }

  return new RedisRateLimitStore({
    prefix,
    sendCommand: (...args) =>
      /** @type {Promise<import('rate-limit-redis').RedisReply>} */ (redis.sendCommand(args)),
  });
}

/**
 * Creates an Express rate-limiting middleware backed by Redis (or in-memory fallback).
 *
 * @param {RateLimiterOptions} options
 * @returns {import('express-rate-limit').RateLimitRequestHandler}
 */
export function createRateLimiter({ limit, skip, prefix, redis, windowMs = RATE_LIMIT_WINDOW_MS }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip,
    store: createStore({ prefix, redis }),
    passOnStoreError: false,
  });
}
