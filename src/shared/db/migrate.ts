import { isRecord } from '../utils/database-results.ts';
import { type DbConnection, executeMigrationSql, queryRows } from './migrate.execute.ts';
import {
  AUTH_VERSION_MIGRATION,
  FINAL_ROLE_MIGRATION,
  MIGRATION_HANDLERS,
  ROLE_INDEX_MIGRATION,
  TIMESTAMP_COLUMN_NAMES,
} from './migrate.handlers.ts';
import {
  ensureHistoryTable,
  loadHistory,
  loadMigrations,
  type Migration,
  recordMigration,
  validateHistory,
} from './migrate.history.ts';
import {
  FINAL_ROLE_COLUMN,
  getRoleColumn,
  getRoleIndex,
  getUserColumns,
  matchesRoleColumn,
  matchesRoleIndex,
  validateAuditSchema,
  validateAuthVersion,
  validateRefreshSchema,
  validateUserBaseline,
} from './migrate.schema.ts';
import { sql } from './sql.ts';

type LockRow = { acquired: 0 | 1 | null };

function isLockRow(row: unknown): row is LockRow {
  return isRecord(row) && (row.acquired === 0 || row.acquired === 1 || row.acquired === null);
}

type MigrateOptions = {
  migrationDirectory?: URL;
};

const DEFAULT_DIRECTORY = new URL('./migrations/', import.meta.url);
const LOCK_TIMEOUT_SECONDS = 30;
const MAX_LOCK_NAME_LENGTH = 64;

/**
 * Applies pending SQL schema migrations under a database advisory lock.
 */
export async function migrate(
  connection: DbConnection,
  database: string,
  { migrationDirectory = DEFAULT_DIRECTORY }: MigrateOptions = {},
): Promise<void> {
  await withMigrationLock(connection, database, async () => {
    await ensureHistoryTable(connection);
    const migrations = await loadMigrations(migrationDirectory);
    const history = await loadHistory(connection);

    validateHistory(history, migrations);

    for (const migration of migrations.slice(history.length)) {
      await applyMigration(connection, migration);
    }

    await validateFinalSchema(connection, migrations);
  });
}

async function withMigrationLock(
  connection: DbConnection,
  database: string,
  work: () => Promise<void>,
) {
  const lock = `schema:${database}`;
  if (lock.length > MAX_LOCK_NAME_LENGTH) {
    throw new Error('Database name too long for migration lock');
  }

  const rows: LockRow[] = await queryRows(
    connection,
    sql`SELECT GET_LOCK(${lock}, ${LOCK_TIMEOUT_SECONDS}) AS acquired`,
    isLockRow,
  );
  if (rows.length !== 1 || rows[0]?.acquired !== 1) {
    throw new Error('Migration lock unavailable');
  }

  const release = async () => connection.execute('SELECT RELEASE_LOCK(?)', [lock]);
  try {
    await work();
  } catch (error) {
    // Keep secondary driver details out of the primary failure.
    await release().catch(() => {});
    throw error;
  }
  await release();
}

async function applyMigration(connection: DbConnection, migration: Migration) {
  const { version, sql } = migration;
  const handler = MIGRATION_HANDLERS[version];
  if (handler) {
    await handler(connection, sql);
  } else {
    await executeMigrationSql(connection, sql);
  }

  await validateMigrationSchema(connection, version);
  await recordMigration(connection, migration);
}

async function validateFinalSchema(connection: DbConnection, migrations: Migration[]) {
  const columns = await getUserColumns(connection);
  await validateUserBaseline(connection, columns);

  if (TIMESTAMP_COLUMN_NAMES.some((name) => !columns.has(name))) {
    throw new Error('User schema timestamps missing');
  }

  const requiresAuthVersion = migrations.some(({ version }) => version === AUTH_VERSION_MIGRATION);
  if (requiresAuthVersion && !columns.has('auth_version')) {
    throw new Error('User schema auth_version missing');
  }

  for (const { version } of migrations) await validateMigrationSchema(connection, version);

  const requiresFinalRole = migrations.some(({ version }) => version === FINAL_ROLE_MIGRATION);
  if (requiresFinalRole && !matchesRoleColumn(await getRoleColumn(connection), FINAL_ROLE_COLUMN)) {
    throw new Error('User schema Member role missing');
  }

  const requiresRoleIndex = migrations.some(({ version }) => version === ROLE_INDEX_MIGRATION);
  if (requiresRoleIndex && !matchesRoleIndex(await getRoleIndex(connection))) {
    throw new Error('User schema role index missing or invalid');
  }
}

async function validateMigrationSchema(connection: DbConnection, version: string) {
  switch (version) {
    case AUTH_VERSION_MIGRATION:
      return validateAuthVersion(connection);
    case '003-refresh-tokens':
      return validateRefreshSchema(connection);
    case '008-audit-events':
      return validateAuditSchema(connection);
  }
}
