import type { Options, ValueDeterminingMiddleware } from 'express-rate-limit';

import type { RedisClient } from './rate-limit.ports.ts';
export interface RateLimiterOptions {
  limit: number | ValueDeterminingMiddleware<number>;
  keyGenerator?: Options['keyGenerator'];
  identifier?: Options['identifier'];
  skip?: Options['skip'];
  prefix?: string;
  redis?: RedisClient | null;
  windowMs?: number;
}

export type StoreOptions = Pick<RateLimiterOptions, 'prefix' | 'redis'>;
