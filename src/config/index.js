import { readFileSync } from 'node:fs';

const ALLOWED_JWT_ALGORITHMS = new Set(['HS256', 'HS384', 'HS512']);
const MIN_SECRET_BYTES = 32;

function createEnvReader(env) {
  const string = (key, fallback) => {
    const value = env[key]?.trim();
    if (value) return value;
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing or empty environment variable: ${key}`);
  };

  const integer = (key, fallback, min, max) => {
    const raw = env[key]?.trim();
    const value = raw ? Number(raw) : fallback;

    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`Invalid ${key}: expected an integer between ${min} and ${max}`);
    }

    return value;
  };

  const enumValue = (key, fallback, allowed) => {
    const value = string(key, fallback);
    if (!allowed.has(value)) {
      throw new Error(`Invalid ${key}: expected one of ${[...allowed].join(', ')}`);
    }
    return value;
  };

  const list = (key) =>
    (env[key] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);

  return { string, integer, enumValue, list };
}

function loadJwtConfig(read) {
  const secret = read.string('SECRET_JWT');

  if (Buffer.byteLength(secret) < MIN_SECRET_BYTES) {
    throw new Error(`SECRET_JWT must be at least ${MIN_SECRET_BYTES} bytes`);
  }

  const expiresIn = read.string('JWT_EXPIRES_IN', '24h');
  if (!/^\d+[smhd]$/.test(expiresIn) || Number(expiresIn.slice(0, -1)) <= 0) {
    throw new Error('JWT_EXPIRES_IN must be a positive duration with s, m, h or d suffix');
  }
  return {
    secret,
    algorithm: read.enumValue('JWT_ALGORITHM', 'HS256', ALLOWED_JWT_ALGORITHMS),
    expiresIn,
  };
}

function loadDbConfig(read, env) {
  const keyPath = env.DB_SERVER_PUBLIC_KEY?.trim();
  const caPath = env.DB_TLS_CA?.trim();
  const production = env.NODE_ENV === 'production';

  if (production && !caPath) {
    throw new Error('DB_TLS_CA is required in production');
  }

  return {
    host: read.string('DB_HOST'),
    port: read.integer('DB_PORT', 3306, 1, 65535),
    user: read.string('DB_USER'),
    password: env.DB_PASSWORD ?? '',
    database: read.string('DB_DATABASE'),
    waitForConnections: true,
    connectionLimit: read.integer('DB_CONN_LIMIT', 10, 1, 100),
    queueLimit: 100,
    connectTimeout: 10_000,
    ...(caPath
      ? {
          ssl: { ca: readFileSync(caPath, 'utf8'), rejectUnauthorized: true, verifyIdentity: true },
        }
      : keyPath && { serverPublicKey: readFileSync(keyPath, 'utf8') }),
  };
}

export function loadConfig(env = process.env) {
  const read = createEnvReader(env);

  return Object.freeze({
    port: read.integer('PORT', 3331, 1, 65535),
    db: Object.freeze(loadDbConfig(read, env)),
    jwt: Object.freeze(loadJwtConfig(read)),
    corsOrigins: Object.freeze(read.list('CORS_ORIGINS')),
    metricsToken: env.METRICS_TOKEN || undefined,
    requestLimit: read.integer('REQUEST_LIMIT', 100, 1, 1000000),
    enableDocs: env.NODE_ENV !== 'production',
    bcryptRounds: read.integer('BCRYPT_ROUNDS', 12, 10, 14),
  });
}
