/** Shared namespace contract for middleware and readiness checks. */
export const RATE_LIMIT_SCOPES = [
  'global',
  'login',
  'login-account',
  'register',
  'refresh',
  'logout',
  'authenticated',
] as const;
export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[number];
export const RATE_LIMIT_PREFIX = 'ratelimit:';
export const rateLimitPrefix = (scope: RateLimitScope): string => `${RATE_LIMIT_PREFIX}${scope}:`;
