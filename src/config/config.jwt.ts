import type { SignOptions } from 'jsonwebtoken';

import {
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
  DEFAULTS,
  DURATION_SECONDS,
  JWT_ALGORITHMS,
  JWT_LEGACY_MAX_WINDOW_MS,
  JWT_SECRET_BYTES,
  MAX_PRODUCTION_JWT_TTL_SECONDS,
  MIN_LOGIN_ACCOUNT_KEY_SECRET_BYTES,
} from './config.constants.ts';
import { ConfigError } from './config.errors.ts';
import type { EnvReader, JwtAlgorithm } from './config.types.ts';

/**
 * JWT configuration.
 */
function readSigningSecret(read: EnvReader, algorithm: JwtAlgorithm) {
  const secret = read.secret('SECRET_JWT');
  const minBytes = JWT_SECRET_BYTES[algorithm];

  if (Buffer.byteLength(secret, 'utf8') < minBytes) {
    throw new ConfigError(`SECRET_JWT must be at least ${minBytes} bytes for ${algorithm}`);
  }

  return secret;
}

function readJwtExpiration(read: EnvReader, production: boolean) {
  const expiresIn = read.string('JWT_EXPIRES_IN', DEFAULTS.jwtExpiresIn);
  const match = /^(\d+)([smhd])$/.exec(expiresIn);

  if (!match) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration with s, m, h or d suffix');
  }

  const [, amount, unit] = match;
  const multiplier = DURATION_SECONDS[unit as keyof typeof DURATION_SECONDS];
  const seconds = Number(amount) * multiplier;

  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration');
  }
  if (production && seconds > MAX_PRODUCTION_JWT_TTL_SECONDS) {
    throw new ConfigError('JWT_EXPIRES_IN cannot exceed one hour in production');
  }

  return expiresIn as SignOptions['expiresIn'];
}

function readJwtScope(read: EnvReader, key: 'JWT_ISSUER' | 'JWT_AUDIENCE', fallback: string) {
  const value = read.string(key, fallback);

  if (value.length > 255 || /[^!-~]/.test(value)) {
    throw new ConfigError(
      `Invalid ${key}: expected 1-255 printable ASCII characters without spaces`,
    );
  }

  return value;
}

function readLegacyJwtDeadline(read: EnvReader): number | undefined {
  const value = read.optional('JWT_LEGACY_ACCEPT_UNTIL');
  if (value === undefined) return undefined;

  const deadline = new Date(value);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ||
    !Number.isFinite(deadline.getTime()) ||
    deadline.toISOString() !== value.replace(/Z$/, '.000Z')
  ) {
    throw new ConfigError('JWT_LEGACY_ACCEPT_UNTIL must be an ISO UTC date (YYYY-MM-DDTHH:mm:ssZ)');
  }

  const cutoff = deadline.getTime();
  if (cutoff > Date.now() + JWT_LEGACY_MAX_WINDOW_MS) {
    throw new ConfigError('JWT_LEGACY_ACCEPT_UNTIL cannot be more than seven days from now');
  }

  return cutoff;
}

export function loadJwtConfig(read: EnvReader, production: boolean) {
  const algorithm = read.enumValue('JWT_ALGORITHM', DEFAULTS.jwtAlgorithm, JWT_ALGORITHMS);

  return Object.freeze({
    secret: readSigningSecret(read, algorithm),
    algorithm,
    expiresIn: readJwtExpiration(read, production),
    issuer: readJwtScope(read, 'JWT_ISSUER', DEFAULT_JWT_ISSUER),
    audience: readJwtScope(read, 'JWT_AUDIENCE', DEFAULT_JWT_AUDIENCE),
    legacyAcceptUntil: readLegacyJwtDeadline(read),
  });
}

/** HMAC key for login rate limiting; independent of the JWT signing secret. */
export function loadLoginAccountKeySecret(read: EnvReader, jwtSecret: string) {
  const secret = read.secret('LOGIN_RATE_LIMIT_HMAC_SECRET');
  if (Buffer.byteLength(secret, 'utf8') < MIN_LOGIN_ACCOUNT_KEY_SECRET_BYTES) {
    throw new ConfigError('LOGIN_RATE_LIMIT_HMAC_SECRET must be at least 32 bytes');
  }
  if (secret === jwtSecret) {
    throw new ConfigError('LOGIN_RATE_LIMIT_HMAC_SECRET must differ from SECRET_JWT');
  }

  return secret;
}
