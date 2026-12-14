import type { RequestHandler } from 'express';

import type { CreateAppOptions, UserApiOptions } from '../app.types.ts';
import type { AuthenticatedRequest } from '../modules/auth/middleware/auth.middleware.types.ts';
import { createLoginAccountLimiter } from '../modules/auth/middleware/login-account-limit.ts';
import {
  ENDPOINT_RATE_LIMITS,
  rateLimitPrefix,
  type RateLimitScope,
} from '../shared/constants/rate-limit.constants.ts';
import { createRateLimiter } from '../shared/middleware/rate-limit/rate-limit.ts';

type RateLimitersOptions = Pick<CreateAppOptions, 'loginAccountKeySecret' | 'redis'> & {
  disableRateLimit: boolean;
  requestLimit: number;
};

type KeyGenerator = Parameters<typeof createRateLimiter>[0]['keyGenerator'];

const authenticatedUserKey: NonNullable<KeyGenerator> = (req) => {
  // The router always runs authentication before this limiter.
  const { currentUser } = req as AuthenticatedRequest & {
    currentUser: NonNullable<AuthenticatedRequest['currentUser']>;
  };
  return String(currentUser.id);
};

/**
 * Creates the global limiter and defers endpoint limiters until route mounting.
 */
export function createRateLimiters({
  loginAccountKeySecret,
  redis,
  disableRateLimit,
  requestLimit,
}: RateLimitersOptions) {
  const skip = () => disableRateLimit;
  const createLimiter = (
    name: RateLimitScope,
    limit: number,
    keyGenerator?: KeyGenerator,
  ): RequestHandler =>
    createRateLimiter({
      limit,
      skip,
      prefix: rateLimitPrefix(name),
      identifier: name,
      keyGenerator,
      redis,
    });

  return {
    globalLimiter: createLimiter('global', requestLimit),
    createUserApiLimiters: (): Omit<
      UserApiOptions,
      'users' | 'authentication' | 'sessionAuth' | 'logger'
    > => ({
      loginLimiter: createLimiter('login', ENDPOINT_RATE_LIMITS.login),
      loginAccountLimiter: createLoginAccountLimiter({
        secret: loginAccountKeySecret,
        redis,
        skip,
      }),
      registerLimiter: createLimiter('register', ENDPOINT_RATE_LIMITS.register),
      refreshLimiter: createLimiter('refresh', ENDPOINT_RATE_LIMITS.refresh),
      logoutLimiter: createLimiter('logout', ENDPOINT_RATE_LIMITS.logout),
      authenticatedLimiter: createLimiter('authenticated', requestLimit, authenticatedUserKey),
    }),
  };
}
