import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

/** @typedef {'HS256' | 'HS384' | 'HS512'} JwtAlgorithm */
/** @typedef {'development' | 'test' | 'production'} NodeEnv */
/** @typedef {(path: string, encoding: 'utf8') => string} ReadFileFn */

/**
 * @typedef {object} EnvReader
 * @property {(key: string) => string | undefined} optional
 * @property {(key: string, fallback?: string) => string} string
 * @property {(key: string, fallback?: string) => string} secret
 * @property {(key: string, fallback: number, min: number, max: number) => number} integer
 * @property {<T extends string>(key: string, fallback: T, allowed: ReadonlySet<T>) => T} enumValue
 * @property {(key: string) => string[]} list
 */

const JWT_SECRET_BYTES = Object.freeze({
  HS256: 32,
  HS384: 48,
  HS512: 64,
});

/** @type {ReadonlySet<JwtAlgorithm>} */
const JWT_ALGORITHMS = new Set(/** @type {JwtAlgorithm[]} */ (Object.keys(JWT_SECRET_BYTES)));

/** @type {ReadonlySet<NodeEnv>} */
const ENVIRONMENTS = new Set(['development', 'test', 'production']);

const DURATION_SECONDS = Object.freeze({
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
});

const METRICS_TOKEN_PATTERN = /^[A-Za-z0-9._~-]{32,}$/;

export const DEFAULT_DB_OPERATION_TIMEOUT_MS = 5_000;

const DEFAULTS = Object.freeze({
  port: 3331,
  environment: /** @type {NodeEnv} */ ('development'),
  dbPort: 3306,
  dbConnectionLimit: 10,
  dbQueueLimit: 100,
  dbConnectTimeoutMs: 10_000,
  jwtAlgorithm: /** @type {JwtAlgorithm} */ ('HS256'),
  jwtExpiresIn: '24h',
  requestLimit: 100,
  bcryptRounds: 12,
});

export class ConfigError extends Error {
  /**
   * @param {string} message
   * @param {ErrorOptions} [options]
   */
  constructor(message, options) {
    super(message, options);
    this.name = 'ConfigError';
  }
}

/**
 * Environment reader: centralizes parsing and validation of single variables.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {EnvReader}
 */
function createEnvReader(env) {
  /** @param {string} key */
  function optional(key) {
    return env[key]?.trim() || undefined;
  }

  /**
   * @template T
   * @param {string} key
   * @param {T | undefined} value
   * @param {T | undefined} fallback
   * @returns {T}
   */
  function withFallback(key, value, fallback) {
    const result = value ?? fallback;

    if (result === undefined) {
      throw new ConfigError(`Missing or empty environment variable: ${key}`);
    }

    return result;
  }

  /**
   * Trimmed value.
   *
   * @param {string} key
   * @param {string} [fallback]
   */
  function string(key, fallback) {
    return withFallback(key, optional(key), fallback);
  }

  /**
   * Untrimmed value, since whitespace can be part of a secret.
   *
   * @param {string} key
   * @param {string} [fallback]
   */
  function secret(key, fallback) {
    return withFallback(key, optional(key) ? env[key] : undefined, fallback);
  }

  /**
   * @param {string} key
   * @param {number} fallback
   * @param {number} min
   * @param {number} max
   */
  function integer(key, fallback, min, max) {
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

  /**
   * @template {string} T
   * @param {string} key
   * @param {T} fallback
   * @param {ReadonlySet<T>} allowed
   * @returns {T}
   */
  function enumValue(key, fallback, allowed) {
    const value = /** @type {T} */ (string(key, fallback));

    if (!allowed.has(value)) {
      throw new ConfigError(`Invalid ${key}: expected one of ${[...allowed].join(', ')}`);
    }

    return value;
  }

  /** @param {string} key */
  function list(key) {
    const values = (env[key] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

    return [...new Set(values)];
  }

  return Object.freeze({ optional, string, secret, integer, enumValue, list });
}

/**
 * @param {string} value
 * @param {string} errorMessage
 * @returns {URL}
 */
function parseUrl(value, errorMessage) {
  try {
    return new URL(value);
  } catch {
    // The cause is left out because it can contain credentials.
    throw new ConfigError(errorMessage);
  }
}

/**
 * JWT configuration.
 *
 * @param {string} secret
 * @param {JwtAlgorithm} algorithm
 */
function validateJwtSecret(secret, algorithm) {
  const minBytes = JWT_SECRET_BYTES[algorithm];

  if (Buffer.byteLength(secret, 'utf8') < minBytes) {
    throw new ConfigError(`SECRET_JWT must be at least ${minBytes} bytes for ${algorithm}`);
  }
}

/**
 * @param {string} expiresIn
 */
function validateJwtExpiration(expiresIn) {
  const match = /^(\d+)([smhd])$/.exec(expiresIn);

  if (!match) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration with s, m, h or d suffix');
  }

  const [, amount, unit] = match;
  const multiplier = DURATION_SECONDS[/** @type {keyof typeof DURATION_SECONDS} */ (unit)];
  const seconds = Number(amount) * multiplier;

  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new ConfigError('JWT_EXPIRES_IN must be a positive duration');
  }
}

/**
 * @param {EnvReader} read
 */
function loadJwtConfig(read) {
  const algorithm = read.enumValue('JWT_ALGORITHM', DEFAULTS.jwtAlgorithm, JWT_ALGORITHMS);

  const secret = read.secret('SECRET_JWT');
  validateJwtSecret(secret, algorithm);

  const expiresIn = /** @type {import('jsonwebtoken').SignOptions['expiresIn']} */ (
    read.string('JWT_EXPIRES_IN', DEFAULTS.jwtExpiresIn)
  );
  validateJwtExpiration(/** @type {string} */ (expiresIn));

  return Object.freeze({ secret, algorithm, expiresIn });
}

/**
 * Database configuration.
 *
 * @param {string} path
 * @param {string} name
 * @param {ReadFileFn} readFile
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
 * Transport security. A CA takes precedence over a server public key.
 *
 * @param {EnvReader} read
 * @param {boolean} production
 * @param {ReadFileFn} readFile
 */
function loadDbSecurity(read, production, readFile) {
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

/**
 * @param {EnvReader} read
 * @param {boolean} production
 * @param {ReadFileFn} readFile
 */
function loadDbConfig(read, production, readFile) {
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
 *
 * @param {string} value
 */
function validateOrigin(value) {
  const url = parseUrl(value, 'CORS_ORIGINS contains an invalid URL');

  if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value) {
    throw new ConfigError('CORS_ORIGINS must contain HTTP or HTTPS origins without paths');
  }

  return url.origin;
}

/**
 * @param {EnvReader} read
 */
function loadCorsOrigins(read) {
  return Object.freeze(read.list('CORS_ORIGINS').map(validateOrigin));
}

/**
 * @param {string} entry
 * @returns {boolean}
 */
function isProxyEntry(entry) {
  const [address, prefix, ...extra] = entry.split('/');
  const family = isIP(address);

  if (!family || extra.length > 0) return false;
  if (prefix === undefined) return true;

  const maxPrefix = family === 4 ? 32 : 128;
  return /^[1-9]\d*$/.test(prefix) && Number(prefix) <= maxPrefix;
}

/**
 * @param {EnvReader} read
 */
function loadTrustedProxies(read) {
  const entries = read.list('TRUST_PROXY_CIDRS');
  if (entries.length === 0) return false;

  if (!entries.every(isProxyEntry)) {
    throw new ConfigError('TRUST_PROXY_CIDRS must contain explicit IP addresses or CIDRs (not /0)');
  }

  return Object.freeze(entries);
}

/**
 * @param {EnvReader} read
 * @param {boolean} production
 */
function loadRedisUrl(read, production) {
  const value = read.optional('REDIS_URL');
  if (!value) return undefined;

  const url = parseUrl(value, 'REDIS_URL must be a valid Redis URL');

  if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname) {
    throw new ConfigError('REDIS_URL must use redis:// or rediss:// with a hostname');
  }
  if (production && url.protocol !== 'rediss:') {
    throw new ConfigError('Production REDIS_URL must use rediss://');
  }

  return value;
}

/**
 * Metrics authentication. Metrics remain disabled when no token is configured.
 * Reads the raw value so surrounding whitespace is rejected, not trimmed.
 *
 * @param {Record<string, string | undefined>} env
 */
function loadMetricsToken(env) {
  const token = env.METRICS_TOKEN;
  if (!token) return undefined;

  if (!METRICS_TOKEN_PATTERN.test(token)) {
    throw new ConfigError('METRICS_TOKEN must be URL-safe and contain at least 32 characters');
  }

  return token;
}

/**
 * Public configuration API.
 *
 * The environment and file reader can be injected for isolated unit testing.
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ readFile?: ReadFileFn }} [options]
 */
export function loadConfig(env = process.env, { readFile = readFileSync } = {}) {
  const read = createEnvReader(env);
  const environment = read.enumValue('NODE_ENV', DEFAULTS.environment, ENVIRONMENTS);
  const production = environment === 'production';

  // Property order determines which error is reported first.
  return Object.freeze({
    port: read.integer('PORT', DEFAULTS.port, 1, 65535),
    db: loadDbConfig(read, production, readFile),
    jwt: loadJwtConfig(read),
    dbOperationTimeoutMs: read.integer(
      'DB_OPERATION_TIMEOUT_MS',
      DEFAULT_DB_OPERATION_TIMEOUT_MS,
      1,
      120_000,
    ),
    redisUrl: loadRedisUrl(read, production),
    corsOrigins: loadCorsOrigins(read),
    trustProxy: loadTrustedProxies(read),
    metricsToken: loadMetricsToken(env),
    requestLimit: read.integer('REQUEST_LIMIT', DEFAULTS.requestLimit, 1, 1_000_000),
    enableDocs: !production,
    bcryptRounds: read.integer('BCRYPT_ROUNDS', DEFAULTS.bcryptRounds, 10, 14),
  });
}
