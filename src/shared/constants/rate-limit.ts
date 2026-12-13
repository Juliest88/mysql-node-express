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

/** Default quotas for the public API and credential-sensitive endpoints. */
export const DEFAULT_REQUEST_LIMIT = 100;
export const RATE_LIMIT_WINDOW_MS = 15 * 60_000;
export const ENDPOINT_RATE_LIMITS = {
  login: 10,
  register: 5,
  refresh: 20,
  logout: 20,
  loginAccount: 5,
} as const;
export const LOGIN_ACCOUNT_WINDOW_MS = 5 * 60_000;
