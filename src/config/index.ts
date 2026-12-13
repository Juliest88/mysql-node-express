import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

import type { SignOptions } from 'jsonwebtoken';

type JwtAlgorithm = 'HS256' | 'HS384' | 'HS512';

type NodeEnv = 'development' | 'test' | 'production';

type ReadFileFn = (path: string, encoding: 'utf8') => string;

type LoadConfigOptions = {
  readFile?: ReadFileFn;
};

interface EnvReader {
  optional: (key: string) => string | undefined;
  string: (key: string, fallback?: string) => string;
  secret: (key: string, fallback?: string) => string;
  integer: (key: string, fallback: number, min: number, max: number) => number;
  enumValue: <T extends string>(key: string, fallback: T, allowed: ReadonlySet<T>) => T;
  list: (key: string) => string[];
}

const JWT_SECRET_BYTES = {
  HS256: 32,
  HS384: 48,
  HS512: 64,
} as const;

const JWT_ALGORITHMS: ReadonlySet<JwtAlgorithm> = new Set(
  Object.keys(JWT_SECRET_BYTES) as JwtAlgorithm[],
);

const ENVIRONMENTS: ReadonlySet<NodeEnv> = new Set(['development', 'test', 'production']);
const REDIS_RATE_LIMIT_MODES = new Set(['redis', 'memory'] as const);
const JWT_LEGACY_MAX_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;

export const DEFAULT_JWT_ISSUER = 'mysql-node-express';
export const DEFAULT_JWT_AUDIENCE = 'mysql-node-express-api';

const DURATION_SECONDS = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
} as const;

const METRICS_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

export const DEFAULT_DB_OPERATION_TIMEOUT_MS = 5_000;

const DEFAULTS = {
  port: 3331,
  environment: 'development' as NodeEnv,
  dbPort: 3306,
  dbConnectionLimit: 10,
  dbQueueLimit: 100,
  dbConnectTimeoutMs: 10_000,
  jwtAlgorithm: 'HS256' as JwtAlgorithm,
  jwtExpiresIn: '15m',
  requestLimit: 100,
  bcryptRounds: 12,
} as const;

export class ConfigError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

/**
 * Environment reader: centralizes parsing and validation of single variables.
 */
function createEnvReader(env: Record<string, string | undefined>): EnvReader {
  function optional(key: string) {
    return env[key]?.trim() || undefined;
  }

  function withFallback<T>(key: string, value: T | undefined, fallback: T | undefined): T {
    const result = value ?? fallback;

    if (result === undefined) {
      throw new ConfigError(`Missing or empty environment variable: ${key}`);
    }

    return result;
  }

  /**
   * Trimmed value.
   */
  function string(key: string, fallback?: string) {
    return withFallback(key, optional(key), fallback);
  }

  /**
   * Untrimmed value, since whitespace can be part of a secret.
   */
  function secret(key: string, fallback?: string) {
    return withFallback(key, optional(key) ? env[key] : undefined, fallback);
  }

  function integer(key: string, fallback: number, min: number, max: number) {
    const raw = optional(key);

    if (raw && !/^\d+$/.test(raw)) {
      throw new ConfigError(`Invalid ${key}: expected a decimal integer`);
    }

    const value = raw ? Number(raw) : fallback;

    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new ConfigError(`Invalid ${key}: expected an integer between ${min} and ${max}`);
    }

    return value;
  }

  function enumValue<T extends string>(key: string, fallback: T, allowed: ReadonlySet<T>): T {
    const value = string(key, fallback) as T;

    if (!allowed.has(value)) {
      throw new ConfigError(`Invalid ${key}: expected one of ${[...allowed].join(', ')}`);
    }

    return value;
  }

  function list(key: string) {
    const values = (env[key] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return [...new Set(values)];
  }

  return Object.freeze({ optional, string, secret, integer, enumValue, list });
}

function parseUrl(value: string, errorMessage: string): URL {
  try {
    return new URL(value);
  } catch {
    // The cause is left out because it can contain credentials.
    throw new ConfigError(errorMessage);
  }
}

/**
 * JWT configuration.
 */
function validateJwtSecret(secret: string, algorithm: JwtAlgorithm) {
  const minBytes = JWT_SECRET_BYTES[algorithm];

  if (Buffer.byteLength(secret, 'utf8') < minBytes) {
    throw new ConfigError(`SECRET_JWT must be at least ${minBytes} bytes for ${algorithm}`);
  }
}

function validateJwtExpiration(expiresIn: string, production: boolean) {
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
  if (production && seconds > 3600) {
    throw new ConfigError('JWT_EXPIRES_IN cannot exceed one hour in production');
  }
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

function loadJwtConfig(read: EnvReader, production: boolean) {
  const algorithm = read.enumValue('JWT_ALGORITHM', DEFAULTS.jwtAlgorithm, JWT_ALGORITHMS);

  const secret = read.secret('SECRET_JWT');
  validateJwtSecret(secret, algorithm);

  const expiresIn = read.string(
    'JWT_EXPIRES_IN',
    DEFAULTS.jwtExpiresIn,
  ) as SignOptions['expiresIn'];
  validateJwtExpiration(expiresIn as string, production);

  return Object.freeze({
    secret,
    algorithm,
    expiresIn,
    issuer: readJwtScope(read, 'JWT_ISSUER', DEFAULT_JWT_ISSUER),
    audience: readJwtScope(read, 'JWT_AUDIENCE', DEFAULT_JWT_AUDIENCE),
    legacyAcceptUntil: readLegacyJwtDeadline(read),
  });
}

/**
 * Database configuration.
 */
function loadCertificate(path: string, name: string, readFile: ReadFileFn) {
  let content;

  try {
    content = readFile(path, 'utf8');
  } catch (error) {
    throw new ConfigError(`Unable to read ${name}`, { cause: error });
  }

  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new ConfigError(`${name} must not be empty`);
  }

  return content;
}

/**
 * Transport security. A CA takes precedence over a server public key.
 */
function loadDbSecurity(read: EnvReader, production: boolean, readFile: ReadFileFn) {
  const caPath = read.optional('DB_TLS_CA');

  if (caPath) {
    return {
      ssl: Object.freeze({
        ca: loadCertificate(caPath, 'DB_TLS_CA', readFile),
        rejectUnauthorized: true,
        verifyIdentity: true,
      }),
    };
  }

  if (production) {
    throw new ConfigError('DB_TLS_CA is required in production');
  }

  const keyPath = read.optional('DB_SERVER_PUBLIC_KEY');

  return keyPath
    ? { serverPublicKey: loadCertificate(keyPath, 'DB_SERVER_PUBLIC_KEY', readFile) }
    : {};
}

function loadDbConfig(read: EnvReader, production: boolean, readFile: ReadFileFn) {
  // Loaded first so TLS problems are reported before other database settings.
  const security = loadDbSecurity(read, production, readFile);

  return Object.freeze({
    host: read.string('DB_HOST'),
    port: read.integer('DB_PORT', DEFAULTS.dbPort, 1, 65535),
    user: read.string('DB_USER'),
    // An empty password is allowed outside production only.
    password: read.secret('DB_PASSWORD', production ? undefined : ''),
    database: read.string('DB_DATABASE'),
    waitForConnections: true,
    connectionLimit: read.integer('DB_CONN_LIMIT', DEFAULTS.dbConnectionLimit, 1, 100),
    queueLimit: read.integer('DB_QUEUE_LIMIT', DEFAULTS.dbQueueLimit, 1, 10_000),
    connectTimeout: read.integer('DB_CONNECT_TIMEOUT_MS', DEFAULTS.dbConnectTimeoutMs, 1, 120_000),
    ...security,
  });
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

function loadCorsOrigins(read: EnvReader) {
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

function loadTrustedProxies(read: EnvReader) {
  const entries = read.list('TRUST_PROXY_CIDRS');
  if (entries.length === 0) return false;

  if (!entries.every(isProxyEntry)) {
    throw new ConfigError('TRUST_PROXY_CIDRS must contain explicit IP addresses or CIDRs (not /0)');
  }

  return Object.freeze(entries);
}

function loadRedisUrl(read: EnvReader, production: boolean) {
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

  return value;
}

/**
 * Metrics authentication. Metrics remain disabled when no token is configured.
 * Reads the raw value so surrounding whitespace is rejected, not trimmed.
 */
function loadMetricsToken(env: Record<string, string | undefined>) {
  const token = env.METRICS_TOKEN;
  if (!token) return undefined;

  if (!METRICS_TOKEN_PATTERN.test(token)) {
    throw new ConfigError('METRICS_TOKEN must be URL-safe and contain at least 32 characters');
  }

  return token;
}

function loadDbOperationTimeout(read: EnvReader): number {
  return read.integer('DB_OPERATION_TIMEOUT_MS', DEFAULT_DB_OPERATION_TIMEOUT_MS, 1, 120_000);
}

/** Loads only database settings; maintenance processes do not need JWT or Redis secrets. */
export function loadDatabaseConfig(
  env: Record<string, string | undefined> = process.env,
  { readFile = readFileSync }: LoadConfigOptions = {},
) {
  const read = createEnvReader(env);
  const environment = read.enumValue('NODE_ENV', DEFAULTS.environment, ENVIRONMENTS);

  return {
    db: loadDbConfig(read, environment === 'production', readFile),
    dbOperationTimeoutMs: loadDbOperationTimeout(read),
  };
}

/**
 * Public configuration API.
 *
 * The environment and file reader can be injected for isolated unit testing.
 */
export function loadConfig(
  env: Record<string, string | undefined> = process.env,
  { readFile = readFileSync }: LoadConfigOptions = {},
) {
  const read = createEnvReader(env);
  const environment = read.enumValue('NODE_ENV', DEFAULTS.environment, ENVIRONMENTS);
  const production = environment === 'production';

  const port = read.integer('PORT', DEFAULTS.port, 1, 65535);
  const db = loadDbConfig(read, production, readFile);
  const jwt = loadJwtConfig(read, production);
  const loginAccountKeySecret = read.secret('LOGIN_RATE_LIMIT_HMAC_SECRET');
  if (Buffer.byteLength(loginAccountKeySecret, 'utf8') < 32) {
    throw new ConfigError('LOGIN_RATE_LIMIT_HMAC_SECRET must be at least 32 bytes');
  }
  if (loginAccountKeySecret === jwt.secret) {
    throw new ConfigError('LOGIN_RATE_LIMIT_HMAC_SECRET must differ from SECRET_JWT');
  }

  return Object.freeze({
    port,
    db,
    jwt,
    loginAccountKeySecret,
    dbOperationTimeoutMs: loadDbOperationTimeout(read),
    redisUrl: loadRedisUrl(read, production),
    corsOrigins: loadCorsOrigins(read),
    trustProxy: loadTrustedProxies(read),
    metricsToken: loadMetricsToken(env),
    requestLimit: read.integer('REQUEST_LIMIT', DEFAULTS.requestLimit, 1, 1_000_000),
    enableDocs: !production,
    bcryptRounds: read.integer('BCRYPT_ROUNDS', DEFAULTS.bcryptRounds, 10, 14),
  });
}
