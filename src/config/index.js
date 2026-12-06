import 'dotenv/config';

export function loadConfig(env = process.env) {
  const required = key => {
    if (!env[key]) throw new Error(`Missing environment variable: ${key}`);
    return env[key];
  };
  const integer = (key, fallback, min, max) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`Invalid ${key}`);
    return value;
  };
  const secret = required('SECRET_JWT');
  if (Buffer.byteLength(secret) < 32) throw new Error('SECRET_JWT must be at least 32 bytes');
  const algorithm = env.JWT_ALGORITHM ?? 'HS256';
  if (!['HS256', 'HS384', 'HS512'].includes(algorithm)) throw new Error('Unsupported JWT algorithm');
  return {
    port: integer('PORT', 3331, 1, 65535),
    db: { host: required('DB_HOST'), port: integer('DB_PORT', 3306, 1, 65535), user: required('DB_USER'), password: env.DB_PASSWORD ?? '', database: required('DB_DATABASE'), waitForConnections: true, connectionLimit: integer('DB_CONN_LIMIT', 10, 1, 100), queueLimit: 100, connectTimeout: 10000 },
    jwt: { secret, algorithm, expiresIn: env.JWT_EXPIRES_IN ?? '24h' },
    corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    bcryptRounds: integer('BCRYPT_ROUNDS', 12, 10, 14),
  };
}
