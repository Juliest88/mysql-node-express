import type { Options, ValueDeterminingMiddleware } from 'express-rate-limit';

export interface RedisClient {
  sendCommand: (args: string[]) => Promise<unknown>;
}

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
