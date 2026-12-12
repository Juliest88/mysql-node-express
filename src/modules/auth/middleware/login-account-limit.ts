import { createHmac } from 'node:crypto';

import { matchedData } from 'express-validator';

import { createRateLimiter } from '../../../shared/middleware/rate-limit.ts';
import type { LoginInput } from '../services/auth.types.ts';

type LoginAccountLimiterOptions = Pick<
  Parameters<typeof createRateLimiter>[0],
  'redis' | 'skip'
> & {
  secret: string;
};

/** A short window limits credential guessing without persisting an account lockout. */
export function createLoginAccountLimiter({ secret, redis, skip }: LoginAccountLimiterOptions) {
  return createRateLimiter({
    limit: 5,
    windowMs: 5 * 60_000,
    prefix: 'ratelimit:login-account:',
    identifier: 'login-account',
    skip,
    redis,
    keyGenerator(req) {
      const { email } = matchedData<Pick<LoginInput, 'email'>>(req, { locations: ['body'] });
      return createHmac('sha256', secret)
        .update('mysql-node-express/login-account/v1\0')
        .update(email)
        .digest('hex');
    },
  });
}
