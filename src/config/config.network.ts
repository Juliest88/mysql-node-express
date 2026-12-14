import { isIP } from 'node:net';

import { METRICS_TOKEN_PATTERN, REDIS_RATE_LIMIT_MODES } from './config.constants.ts';
import { ConfigError } from './config.errors.ts';
import type { EnvReader } from './config.types.ts';

function parseUrl(value: string, errorMessage: string): URL {
  try {
    return new URL(value);
  } catch {
    // The cause is left out because it can contain credentials.
    throw new ConfigError(errorMessage);
  }
}

/**
 * Network configuration.
 */
function validateOrigin(value: string) {
  const url = parseUrl(value, 'CORS_ORIGINS contains an invalid URL');

  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new ConfigError('CORS_ORIGINS must contain HTTP or HTTPS origins without paths');
  }

  return url.origin;
}

export function loadCorsOrigins(read: EnvReader) {
  return Object.freeze(read.list('CORS_ORIGINS').map(validateOrigin));
}

function isProxyEntry(entry: string): boolean {
  const [address = '', prefix, ...extra] = entry.split('/');
  const family = isIP(address);

  if (!family || extra.length > 0) return false;
  if (prefix === undefined) return true;

  const maxPrefix = family === 4 ? 32 : 128;
  return /^[1-9]\d*$/.test(prefix) && Number(prefix) <= maxPrefix;
}

export function loadTrustedProxies(read: EnvReader) {
  const entries = read.list('TRUST_PROXY_CIDRS');
  if (entries.length === 0) return false;

  if (!entries.every(isProxyEntry)) {
    throw new ConfigError('TRUST_PROXY_CIDRS must contain explicit IP addresses or CIDRs (not /0)');
  }

  return Object.freeze(entries);
}

export function loadRedisUrl(read: EnvReader, production: boolean) {
  const value = read.optional('REDIS_URL');
  const mode = read.enumValue(
    'REDIS_RATE_LIMIT_MODE',
    production || value ? 'redis' : 'memory',
    REDIS_RATE_LIMIT_MODES,
  );

  if (mode === 'memory') {
    if (production) throw new ConfigError('Redis is required in production');
    if (value) throw new ConfigError('REDIS_URL must be unset with REDIS_RATE_LIMIT_MODE=memory');
    return undefined;
  }
  if (!value) {
    throw new ConfigError(
      'REDIS_URL is required in Redis mode. Use REDIS_RATE_LIMIT_MODE=memory only for a single instance.',
    );
  }

  validateRedisEndpoint(value, production);
  return value;
}

function validateRedisEndpoint(value: string, production: boolean): void {
  const url = parseUrl(value, 'REDIS_URL must be a valid Redis URL');

  if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
    throw new ConfigError('REDIS_URL must use redis:// or rediss:// with a hostname');
  }
  if (production && url.protocol !== 'rediss:') {
    throw new ConfigError('Production REDIS_URL must use rediss://');
  }
  if (production && !url.password) {
    throw new ConfigError('Redis authentication is required in production');
  }
}

/**
 * Metrics authentication. Metrics remain disabled when no token is configured.
 * Reads the raw value so surrounding whitespace is rejected, not trimmed.
 */
export function loadMetricsToken(env: Record<string, string | undefined>) {
  const token = env.METRICS_TOKEN;
  if (!token) return undefined;

  if (!METRICS_TOKEN_PATTERN.test(token)) {
    throw new ConfigError('METRICS_TOKEN must be URL-safe and contain at least 32 characters');
  }

  return token;
}
