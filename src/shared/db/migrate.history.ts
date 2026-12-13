import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';

import { isRecord } from '../utils/database-results.ts';
import { type DbConnection, queryRows } from './migrate.execute.ts';
import { sql } from './sql.ts';

type MigrationHistoryRow = { version: string; checksum: string };

export interface Migration {
  version: string;
  sql: string;
  checksum: string;
}

const MIGRATION_FILE_PATTERN = /^\d{3}-[a-z0-9-]+\.sql$/;

function isHistoryRow(row: unknown): row is MigrationHistoryRow {
  return (
    isRecord(row) &&
    typeof row.version === 'string' &&
    MIGRATION_FILE_PATTERN.test(`${row.version}.sql`) &&
    typeof row.checksum === 'string' &&
    /^[a-f0-9]{64}$/.test(row.checksum)
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export async function ensureHistoryTable(connection: DbConnection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

export async function loadMigrations(migrationDirectory: URL): Promise<Migration[]> {
  const files = (await readdir(migrationDirectory))
    .filter((name) => MIGRATION_FILE_PATTERN.test(name))
    .sort();

  return Promise.all(
    files.map(async (file) => {
      const path = new URL(file, migrationDirectory);
      if (!(await lstat(path)).isFile()) throw new Error('Migration must be a regular file');
      const sql = await readFile(path, 'utf8');
      return { version: file.slice(0, -'.sql'.length), sql, checksum: digest(sql) };
    }),
  );
}

export function loadHistory(connection: DbConnection): Promise<MigrationHistoryRow[]> {
  return queryRows(
    connection,
    sql`SELECT version, checksum FROM schema_migrations ORDER BY version`,
    isHistoryRow,
  );
}

/**
 * Requires the applied history to be an unchanged prefix of the migration files.
 */
export function validateHistory(history: MigrationHistoryRow[], migrations: Migration[]) {
  const mismatch = history.find(
    ({ version, checksum }, index) =>
      migrations[index]?.version !== version || migrations[index].checksum !== checksum,
  );

  if (mismatch) {
    throw new Error(`Migration history mismatch: ${mismatch.version}`);
  }
}

export async function recordMigration(connection: DbConnection, { version, checksum }: Migration) {
  await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
    version,
    checksum,
  ]);
}
