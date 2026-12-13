import { readFileSync } from 'node:fs';

import { DEFAULTS } from './config.constants.ts';
import { loadDbConfig, loadDbOperationTimeout } from './config.db.ts';
import { createEnvReader, readNodeEnv } from './config.env.ts';
import { loadJwtConfig, loadLoginAccountKeySecret } from './config.jwt.ts';
import {
  loadCorsOrigins,
  loadMetricsToken,
  loadRedisUrl,
  loadTrustedProxies,
} from './config.network.ts';
import type { DatabasePurpose, LoadConfigOptions } from './config.types.ts';

export {
  DEFAULT_DB_OPERATION_TIMEOUT_MS,
  DEFAULT_JWT_AUDIENCE,
  DEFAULT_JWT_ISSUER,
} from './config.constants.ts';
export { readNodeEnv } from './config.env.ts';
export { ConfigError } from './config.errors.ts';

function createContext(env: Record<string, string | undefined>) {
  const read = createEnvReader(env);
  const environment = readNodeEnv(env.NODE_ENV);

  return { read, environment, production: environment === 'production' };
}

/** Loads only database settings; maintenance processes do not need JWT or Redis secrets. */
export function loadDatabaseConfig(
  env: Record<string, string | undefined> = process.env,
  { readFile = readFileSync, purpose }: LoadConfigOptions & { purpose?: DatabasePurpose } = {},
) {
  const { read, production } = createContext(env);

  return {
    db: loadDbConfig(read, production, readFile, purpose),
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
  const { read, environment, production } = createContext(env);

  const port = read.integer('PORT', DEFAULTS.port, 1, 65535);
  const db = loadDbConfig(read, production, readFile);
  const jwt = loadJwtConfig(read, production);
  const loginAccountKeySecret = loadLoginAccountKeySecret(read, jwt.secret);

  return Object.freeze({
    environment,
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
