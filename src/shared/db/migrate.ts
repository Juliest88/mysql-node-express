import { isRecord } from '../utils/database-results.ts';
import { type DbConnection, executeMigrationSql, queryRows } from './migrate.execute.ts';
import { MIGRATION_REGISTRY, TIMESTAMP_COLUMN_NAMES } from './migrate.handlers.ts';
import {
  ensureHistoryTable,
  loadHistory,
  loadMigrations,
  type Migration,
  recordMigration,
  validateHistory,
} from './migrate.history.ts';
import { getUserColumns, validateUserBaseline } from './migrate.schema.ts';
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
  const rules = MIGRATION_REGISTRY[version];

  await (rules?.apply ?? executeMigrationSql)(connection, sql);
  await rules?.verify?.(connection);
  await recordMigration(connection, migration);
}

async function validateFinalSchema(connection: DbConnection, migrations: Migration[]) {
  const columns = await getUserColumns(connection);
  await validateUserBaseline(connection, columns);

  if (TIMESTAMP_COLUMN_NAMES.some((name) => !columns.has(name))) {
    throw new Error('User schema timestamps missing');
  }

  // Separate passes keep the order of failures: columns, definitions, then final state.
  const shipped = migrations.map(({ version }) => MIGRATION_REGISTRY[version] ?? {});
  const missing = shipped
    .flatMap(({ requiredColumns = [] }) => requiredColumns)
    .find((column) => !columns.has(column));
  if (missing) throw new Error(`User schema ${missing} missing`);

  for (const rules of shipped) await rules.verify?.(connection);
  for (const rules of shipped) await rules.verifyFinal?.(connection);
}
