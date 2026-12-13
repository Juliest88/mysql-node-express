import { DEFAULT_DB_OPERATION_TIMEOUT_MS, DEFAULTS } from './config.constants.ts';
import { ConfigError } from './config.errors.ts';
import type { DatabasePurpose, EnvReader, ReadFileFn } from './config.types.ts';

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

function runtimeCredentials(read: EnvReader, production: boolean, user: string) {
  return { user, password: read.secret('DB_PASSWORD', production ? undefined : '') };
}

/** Outside production, migrations may fall back to the runtime account. */
function migrationCredentials(read: EnvReader, production: boolean, runtimeUser: string) {
  const migrationUser = read.optional('DB_MIGRATION_USER');
  if (migrationUser) {
    if (production && migrationUser === runtimeUser) {
      throw new ConfigError('DB_MIGRATION_USER must differ from the runtime DB user in production');
    }
    return { user: migrationUser, password: read.secret('DB_MIGRATION_PASSWORD') };
  }
  if (production || read.hasNonEmptyRawValue('DB_MIGRATION_PASSWORD')) {
    throw new ConfigError('A separate DB_MIGRATION_USER is required');
  }
  return runtimeCredentials(read, production, runtimeUser);
}

function databaseCredentials(read: EnvReader, production: boolean, purpose: DatabasePurpose) {
  const user = read.string('DB_USER');
  return purpose === 'migration'
    ? migrationCredentials(read, production, user)
    : runtimeCredentials(read, production, user);
}

export function loadDbConfig(
  read: EnvReader,
  production: boolean,
  readFile: ReadFileFn,
  purpose: DatabasePurpose = 'runtime',
) {
  // Loaded first so TLS problems are reported before other database settings.
  const security = loadDbSecurity(read, production, readFile);

  return Object.freeze({
    host: read.string('DB_HOST'),
    port: read.integer('DB_PORT', DEFAULTS.dbPort, 1, 65535),
    ...databaseCredentials(read, production, purpose),
    database: read.string('DB_DATABASE'),
    waitForConnections: true,
    connectionLimit: read.integer('DB_CONN_LIMIT', DEFAULTS.dbConnectionLimit, 1, 100),
    queueLimit: read.integer('DB_QUEUE_LIMIT', DEFAULTS.dbQueueLimit, 1, 10_000),
    connectTimeout: read.integer('DB_CONNECT_TIMEOUT_MS', DEFAULTS.dbConnectTimeoutMs, 1, 120_000),
    ...security,
  });
}

export function loadDbOperationTimeout(read: EnvReader): number {
  return read.integer('DB_OPERATION_TIMEOUT_MS', DEFAULT_DB_OPERATION_TIMEOUT_MS, 1, 120_000);
}
