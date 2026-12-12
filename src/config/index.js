import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

const JWT_SECRET_BYTES = Object.freeze({
  HS256: 32,
  HS384: 48,
  HS512: 64,
});

const JWT_ALGORITHMS = new Set(Object.keys(JWT_SECRET_BYTES));

const ENVIRONMENTS = new Set(['development', 'test', 'production']);

const DURATION_SECONDS = Object.freeze({
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
});

const METRICS_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

const DEFAULTS = Object.freeze({
  port: 3331,
  environment: 'development',
  dbPort: 3306,
  dbConnectionLimit: 10,
  dbQueueLimit: 100,
  dbConnectTimeoutMs: 10_000,
  jwtAlgorithm: 'HS256',
  jwtExpiresIn: '24h',
  requestLimit: 100,
  bcryptRounds: 12,
});

export class ConfigError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

/**
 * Environment reader.
 *
 * Centralizes configuration parsing and validation.
 */

function createEnvReader(env) {
  function string(key, fallback) {
    const value = env[key]?.trim();

    if (value) return value;
    if (fallback !== undefined) return fallback;

    throw new ConfigError(`Missing or empty environment variable: ${key}`);
  }

  function secret(key, fallback) {
    const value = env[key];

    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }

    if (fallback !== undefined) return fallback;

    throw new ConfigError(`Missing or empty environment variable: ${key}`);
  }

  function integer(key, fallback, min, max) {
    const raw = env[key]?.trim();

    if (raw && !/^\d+$/.test(raw)) {
      throw new ConfigError(`Invalid ${key}: expected a decimal integer`);
    }

    const value = raw ? Number(raw) : fallback;

    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw new ConfigError(`Invalid ${key}: expected an integer between ${min} and ${max}`);
    }

    return value;
  }

  function enumValue(key, fallback, allowed) {
    const value = string(key, fallback);

    if (!allowed.has(value)) {
      throw new ConfigError(`Invalid ${key}: expected one of ${[...allowed].join(', ')}`);
    }

    return value;
  }

  function optional(key) {
    return env[key]?.trim() || undefined;
  }

  function list(key) {
    const values = (env[key] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return [...new Set(values)];
  }

  return Object.freeze({
    string,
    secret,
    integer,
    enumValue,
    optional,
    list,
  });
}

/**
 * JWT configuration.
 */

function validateJwtSecret(secret, algorithm) {
  const minBytes = JWT_SECRET_BYTES[algorithm];

  if (Buffer.byteLength(secret, 'utf8') < minBytes) {
    throw new ConfigError(`SECRET_JWT must be at least ${minBytes} bytes for ${algorithm}`);
  }
}

function validateJwtExpiration(expiresIn) {
  const match = /^(\d+)([smhd])$/.exec(expiresIn);

  if (!match) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration with s, m, h or d suffix');
  }

  const [, amount, unit] = match;

  const seconds = Number(amount) * DURATION_SECONDS[unit];

  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration');
  }
}

function loadJwtConfig(read) {
  const algorithm = read.enumValue('JWT_ALGORITHM', DEFAULTS.jwtAlgorithm, JWT_ALGORITHMS);

  const secret = read.secret('SECRET_JWT');

  validateJwtSecret(secret, algorithm);

  const expiresIn = read.string('JWT_EXPIRES_IN', DEFAULTS.jwtExpiresIn);

  validateJwtExpiration(expiresIn);

  return Object.freeze({
    secret,
    algorithm,
    expiresIn,
  });
}

/**
 * Certificate loading adapter.
 */

function loadCertificate(path, name, readFile) {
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
 * Database transport security.
 */

function loadDbSecurity(read, production, readFile) {
  const caPath = read.optional('DB_TLS_CA');
  const keyPath = read.optional('DB_SERVER_PUBLIC_KEY');

  if (production && !caPath) {
    throw new ConfigError('DB_TLS_CA is required in production');
  }

  if (caPath) {
    return {
      ssl: Object.freeze({
        ca: loadCertificate(caPath, 'DB_TLS_CA', readFile),
        rejectUnauthorized: true,
        verifyIdentity: true,
      }),
    };
  }

  if (keyPath) {
    return {
      serverPublicKey: loadCertificate(keyPath, 'DB_SERVER_PUBLIC_KEY', readFile),
    };
  }

  return {};
}

function loadDbPassword(read, production) {
  return production ? read.secret('DB_PASSWORD') : read.secret('DB_PASSWORD', '');
}

/**
 * Database configuration.
 */

function loadDbConfig(read, production, readFile) {
  const security = loadDbSecurity(read, production, readFile);

  return Object.freeze({
    host: read.string('DB_HOST'),

    port: read.integer('DB_PORT', DEFAULTS.dbPort, 1, 65535),

    user: read.string('DB_USER'),

    password: loadDbPassword(read, production),

    database: read.string('DB_DATABASE'),

    waitForConnections: true,

    connectionLimit: read.integer('DB_CONN_LIMIT', DEFAULTS.dbConnectionLimit, 1, 100),

    queueLimit: read.integer('DB_QUEUE_LIMIT', DEFAULTS.dbQueueLimit, 1, 10_000),

    connectTimeout: read.integer('DB_CONNECT_TIMEOUT_MS', DEFAULTS.dbConnectTimeoutMs, 1, 120_000),

    ...security,
  });
}

/**
 * CORS configuration.
 */

function validateOrigin(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('CORS_ORIGINS contains an invalid URL');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new ConfigError('CORS_ORIGINS must contain HTTP or HTTPS origins without paths');
  }

  return url.origin;
}

function loadCorsOrigins(read) {
  const origins = read.list('CORS_ORIGINS').map(validateOrigin);

  return Object.freeze(origins);
}

function loadTrustedProxies(read) {
  const entries = read.list('TRUST_PROXY_CIDRS');
  if (entries.length === 0) return false;

  for (const entry of entries) {
    const [address, prefix, ...extra] = entry.split('/');
    const family = isIP(address);
    const maxPrefix = family === 4 ? 32 : 128;
    if (
      !family ||
      extra.length > 0 ||
      (prefix !== undefined && (!/^[1-9]\d*$/.test(prefix) || Number(prefix) > maxPrefix))
    ) {
      throw new ConfigError(
        'TRUST_PROXY_CIDRS must contain explicit IP addresses or CIDRs (not /0)',
      );
    }
  }

  return Object.freeze(entries);
}

/**
 * Metrics authentication.
 *
 * Metrics remain disabled when no token is configured.
 */

function loadMetricsToken(env) {
  const token = env.METRICS_TOKEN;

  if (!token) return undefined;

  if (!METRICS_TOKEN_PATTERN.test(token)) {
    throw new ConfigError('METRICS_TOKEN must be URL-safe and contain at least 32 characters');
  }

  return token;
}

function loadRedisUrl(read, production) {
  const value = read.optional('REDIS_URL');
  if (!value) return undefined;

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError('REDIS_URL must be a valid Redis URL');
  }

  if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
    throw new ConfigError('REDIS_URL must use redis:// or rediss:// with a hostname');
  }
  if (production && url.protocol !== 'rediss:') {
    throw new ConfigError('Production REDIS_URL must use rediss://');
  }
  return value;
}

/**
 * Public configuration API.
 *
 * The environment and file reader can be injected
 * for isolated unit testing.
 */

export function loadConfig(env = process.env, { readFile = readFileSync } = {}) {
  const read = createEnvReader(env);

  const environment = read.enumValue('NODE_ENV', DEFAULTS.environment, ENVIRONMENTS);

  const production = environment === 'production';

  return Object.freeze({
    port: read.integer('PORT', DEFAULTS.port, 1, 65535),

    db: loadDbConfig(read, production, readFile),

    jwt: loadJwtConfig(read),

    redisUrl: loadRedisUrl(read, production),

    corsOrigins: loadCorsOrigins(read),

    trustProxy: loadTrustedProxies(read),

    metricsToken: loadMetricsToken(env),

    requestLimit: read.integer('REQUEST_LIMIT', DEFAULTS.requestLimit, 1, 1_000_000),

    enableDocs: !production,

    bcryptRounds: read.integer('BCRYPT_ROUNDS', DEFAULTS.bcryptRounds, 10, 14),
  });
}
