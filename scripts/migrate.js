import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

import mysql from 'mysql2/promise';

import { loadConfig } from '../src/config/index.js';
import { migrate } from '../src/db/migrate.js';

const DEFAULTS = Object.freeze({
  connectTimeoutMs: 10_000,
  lockTimeoutSeconds: 60,
});

const POOL_OPTIONS = Object.freeze([
  'waitForConnections',
  'connectionLimit',
  'queueLimit',
  'maxIdle',
  'idleTimeout',
]);

class MigrationConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MigrationConfigError';
  }
}

/**
 * Configuration validation.
 */

function parseInteger(value, fallback, min, max, name) {
  const number = Number(value ?? fallback);

  if (!Number.isInteger(number) || number < min || number > max) {
    throw new MigrationConfigError(`${name} must be an integer between ${min} and ${max}`);
  }

  return number;
}

function validateCredentials(user, password) {
  if (user && !password) {
    throw new MigrationConfigError('DB_MIGRATION_PASSWORD is required for the migration account');
  }

  if (!user && password) {
    throw new MigrationConfigError(
      'DB_MIGRATION_USER is required when DB_MIGRATION_PASSWORD is provided',
    );
  }
}

function validateProductionUser(migrationUser, runtimeUser) {
  if (!migrationUser) {
    throw new MigrationConfigError('A separate DB_MIGRATION_USER is required in production');
  }

  if (migrationUser === runtimeUser) {
    throw new MigrationConfigError(
      'DB_MIGRATION_USER must differ from the runtime DB user in production',
    );
  }
}

function resolveCredentials(dbConfig, env) {
  const migrationUser = env.DB_MIGRATION_USER?.trim();
  const migrationPassword = env.DB_MIGRATION_PASSWORD;

  validateCredentials(migrationUser, migrationPassword);

  if (env.NODE_ENV === 'production') {
    validateProductionUser(migrationUser, dbConfig.user);
  }

  return {
    user: migrationUser || dbConfig.user,
    password: migrationUser ? migrationPassword : dbConfig.password,
  };
}

/**
 * Preserve connection settings while removing pool-only options.
 *
 * This preserves SSL, authentication plugins, RSA public keys,
 * socket settings and existing connection configuration.
 */
function withoutPoolOptions(dbConfig) {
  return Object.fromEntries(
    Object.entries(dbConfig).filter(([key]) => !POOL_OPTIONS.includes(key)),
  );
}

/**
 * Resolve a dedicated migration connection configuration.
 */
export function resolveMigrationConnectionOptions(dbConfig, env = process.env) {
  const credentials = resolveCredentials(dbConfig, env);

  const connectTimeout = parseInteger(
    env.DB_MIGRATION_CONNECT_TIMEOUT_MS,
    dbConfig.connectTimeout ?? DEFAULTS.connectTimeoutMs,
    1,
    120_000,
    'DB_MIGRATION_CONNECT_TIMEOUT_MS',
  );

  return {
    ...withoutPoolOptions(dbConfig),
    ...credentials,
    connectTimeout,
    multipleStatements: false,
  };
}

function resolveLockTimeout(env) {
  return parseInteger(
    env.DB_MIGRATION_LOCK_TIMEOUT_SECONDS,
    DEFAULTS.lockTimeoutSeconds,
    1,
    3600,
    'DB_MIGRATION_LOCK_TIMEOUT_SECONDS',
  );
}

/**
 * Apply session-scoped timeouts.
 *
 * These settings affect only the migration connection.
 */
async function configureSession(connection, lockTimeout) {
  await connection.query('SET SESSION lock_wait_timeout = ?', [lockTimeout]);

  await connection.query('SET SESSION innodb_lock_wait_timeout = ?', [lockTimeout]);
}

/**
 * Resource lifecycle management.
 *
 * Preserve the primary operation error if connection cleanup
 * also fails.
 */
async function withConnection(connection, operation) {
  let operationFailed = false;
  let operationError;
  let cleanupFailed = false;
  let cleanupError;
  let result;

  try {
    result = await operation(connection);
  } catch (error) {
    operationFailed = true;
    operationError = error;
  }

  try {
    await connection.end();
  } catch (error) {
    cleanupFailed = true;
    cleanupError = error;

    try {
      connection.destroy?.();
    } catch {
      // Preserve the original cleanup error.
    }
  }

  if (operationFailed) {
    throw operationError;
  }

  if (cleanupFailed) {
    throw cleanupError;
  }

  return result;
}

/**
 * Public migration orchestrator.
 *
 * Dependencies can be injected for isolated unit testing.
 */
export async function runMigrations({
  config,
  env = process.env,
  connect = mysql.createConnection,
  migrateFn = migrate,
} = {}) {
  const started = performance.now();

  const resolvedConfig = config ?? loadConfig();

  const connectionOptions = resolveMigrationConnectionOptions(resolvedConfig.db, env);

  const lockTimeout = resolveLockTimeout(env);

  const connection = await connect(connectionOptions);

  await withConnection(connection, async (client) => {
    await configureSession(client, lockTimeout);

    await migrateFn(client, connectionOptions.database);
  });

  return {
    success: true,
    durationMs: Number((performance.now() - started).toFixed(2)),
  };
}

/**
 * Safe error presentation.
 *
 * Avoid printing SQL statements, credentials,
 * connection options or raw database errors.
 */
function formatMigrationError(error) {
  if (error instanceof MigrationConfigError) {
    return error.message;
  }

  const code = error?.code;

  if (typeof code === 'string' && /^[A-Z0-9_]{1,64}$/.test(code)) {
    return `Database operation failed (${code})`;
  }

  return 'Migration execution failed. Review protected diagnostic logs.';
}

/**
 * CLI adapter.
 */
async function runCli() {
  try {
    const report = await runMigrations();

    console.log('Schema migrations complete.');
    console.log(`Duration: ${report.durationMs}ms`);
  } catch (error) {
    console.error(`Schema migration failed: ${formatMigrationError(error)}`);

    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
