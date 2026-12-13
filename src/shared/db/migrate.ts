import { createHash } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';

import type { Connection, PoolConnection } from 'mysql2/promise';

import { assertStatement, sql, type SqlStatement } from './sql.ts';

type DbConnection = PoolConnection | Connection;

type LockRow = { acquired: number };

type MigrationHistoryRow = { version: string; checksum: string };

type ColumnRow = { name: string };
type RoleColumnRow = { type: string; defaultValue: string; nullable: string };

interface IndexRow {
  Key_name: string;
  Column_name: string;
  Non_unique: number;
  Seq_in_index: number;
  Sub_part: number | null | undefined;
  Collation: string | null;
  Index_type: string;
  Visible: string;
}

interface Migration {
  version: string;
  sql: string;
  checksum: string;
}

type MigrateOptions = {
  migrationDirectory?: URL;
};

type MigrationHandler = (connection: DbConnection, sql: string) => Promise<void>;

const DEFAULT_DIRECTORY = new URL('./migrations/', import.meta.url);
const MIGRATION_FILE_PATTERN = /^\d{3}-[a-z0-9-]+\.sql$/;
const LOCK_TIMEOUT_SECONDS = 30;
const MAX_LOCK_NAME_LENGTH = 64;
const AUTH_VERSION_MIGRATION = '002-auth-version';
const FINAL_ROLE_MIGRATION = '006-contract-user-role';
const ROLE_INDEX_MIGRATION = '007-index-user-role';
const ROLE_INDEX_COLUMNS = ['role', 'id'];

const LEGACY_ROLE_COLUMN = { type: "enum('Admin','SuperUser')", defaultValue: 'SuperUser' };
const EXPANDED_ROLE_COLUMN = {
  type: "enum('Admin','SuperUser','Member')",
  defaultValue: 'SuperUser',
};
const FINAL_ROLE_COLUMN = { type: "enum('Admin','Member')", defaultValue: 'Member' };

const REQUIRED_USER_COLUMNS = [
  'id',
  'username',
  'password',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
];
const REQUIRED_UNIQUE_COLUMNS = ['id', 'username', 'email'];
const TIMESTAMP_COLUMNS = Object.freeze({
  created_at: 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
  updated_at: 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
});

/** Migrations that need more than running their SQL file. */
const MIGRATION_HANDLERS: Partial<Record<string, MigrationHandler>> = {
  '001-users': applyUsersBaseline,
  [AUTH_VERSION_MIGRATION]: applyAuthVersionMigration,
  '004-expand-user-role': (connection, sql) =>
    applyRoleColumnMigration(connection, sql, LEGACY_ROLE_COLUMN, EXPANDED_ROLE_COLUMN),
  [FINAL_ROLE_MIGRATION]: (connection, sql) =>
    applyRoleColumnMigration(
      connection,
      sql,
      EXPANDED_ROLE_COLUMN,
      FINAL_ROLE_COLUMN,
      assertRoleContractionSafe,
    ),
  [ROLE_INDEX_MIGRATION]: applyRoleIndexMigration,
};

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function queryRows<T>(connection: DbConnection, statement: SqlStatement): Promise<T[]> {
  assertStatement(statement);
  // Runtime-verified metadata statement; no raw SQL arguments are accepted.
  const [rows] = await connection.execute(statement.text, [...statement.values]); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
  return rows as unknown as T[];
}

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
  );
  if (rows[0]?.acquired !== 1) {
    throw new Error('Migration lock unavailable');
  }

  try {
    await work();
  } finally {
    await connection.execute('SELECT RELEASE_LOCK(?)', [lock]);
  }
}

async function ensureHistoryTable(connection: DbConnection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

async function loadMigrations(migrationDirectory: URL): Promise<Migration[]> {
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

function loadHistory(connection: DbConnection): Promise<MigrationHistoryRow[]> {
  return queryRows(
    connection,
    sql`SELECT version, checksum FROM schema_migrations ORDER BY version`,
  );
}

/**
 * Requires the applied history to be an unchanged prefix of the migration files.
 */
function validateHistory(history: MigrationHistoryRow[], migrations: Migration[]) {
  const mismatch = history.find(
    ({ version, checksum }, index) =>
      migrations[index]?.version !== version || migrations[index].checksum !== checksum,
  );

  if (mismatch) {
    throw new Error(`Migration history mismatch: ${mismatch.version}`);
  }
}

/** Raw SQL is confined to trusted migration files loaded above. */
async function executeMigrationSql(connection: DbConnection, sql: string) {
  // SQL comes only from reviewed regular migration files in the deployment artifact.
  await connection.query(sql); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
}

async function applyMigration(connection: DbConnection, { version, sql, checksum }: Migration) {
  const handler = MIGRATION_HANDLERS[version];
  if (handler) {
    await handler(connection, sql);
  } else {
    await executeMigrationSql(connection, sql);
  }

  await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
    version,
    checksum,
  ]);
}

async function applyUsersBaseline(connection: DbConnection, sql: string) {
  let columns = await getUserColumns(connection);
  if (!columns.size) {
    await executeMigrationSql(connection, sql);
    columns = await getUserColumns(connection);
  }

  await validateUserBaseline(connection, columns);

  for (const [name, definition] of Object.entries(TIMESTAMP_COLUMNS)) {
    if (!columns.has(name)) {
      await connection.query(`ALTER TABLE user ADD COLUMN ${name} ${definition}`);
    }
  }
}

async function applyAuthVersionMigration(connection: DbConnection, sql: string) {
  // MySQL DDL can commit before its history entry; skip a completed column addition on retry.
  const columns = await getUserColumns(connection);
  if (!columns.has('auth_version')) {
    await executeMigrationSql(connection, sql);
  }
}

function getRoleIndex(connection: DbConnection): Promise<IndexRow[]> {
  return queryRows(connection, sql`SHOW INDEX FROM user WHERE Key_name = 'ix_user_role_id'`);
}

function matchesRoleIndex(rows: IndexRow[]): boolean {
  return (
    rows.length === ROLE_INDEX_COLUMNS.length &&
    ROLE_INDEX_COLUMNS.every((column, index) =>
      rows.some(
        (row) =>
          row.Column_name === column &&
          Number(row.Seq_in_index) === index + 1 &&
          Number(row.Non_unique) === 1 &&
          row.Sub_part === null &&
          row.Collation === 'A' &&
          row.Index_type === 'BTREE' &&
          row.Visible === 'YES',
      ),
    )
  );
}

async function applyRoleIndexMigration(connection: DbConnection, sql: string) {
  // DDL may already be committed if recording migration history was interrupted.
  const index = await getRoleIndex(connection);
  if (!index.length) {
    await executeMigrationSql(connection, sql);
  } else if (!matchesRoleIndex(index)) {
    throw new Error('Unsupported user role index definition');
  }
}

async function getRoleColumn(connection: DbConnection) {
  const [column] = await queryRows<RoleColumnRow>(
    connection,
    sql`SELECT COLUMN_TYPE AS type, COLUMN_DEFAULT AS defaultValue, IS_NULLABLE AS nullable
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'role'`,
  );
  return column;
}

function matchesRoleColumn(
  column: RoleColumnRow | undefined,
  expected: Pick<RoleColumnRow, 'type' | 'defaultValue'>,
) {
  return (
    column?.type === expected.type &&
    column.defaultValue === expected.defaultValue &&
    column.nullable === 'NO'
  );
}

async function applyRoleColumnMigration(
  connection: DbConnection,
  sql: string,
  before: Pick<RoleColumnRow, 'type' | 'defaultValue'>,
  after: Pick<RoleColumnRow, 'type' | 'defaultValue'>,
  validateBeforeAlter?: (connection: DbConnection) => Promise<void>,
) {
  const column = await getRoleColumn(connection);
  // DDL can succeed before its history entry is written. Resume without repeating it.
  if (matchesRoleColumn(column, after)) return;
  if (!matchesRoleColumn(column, before)) {
    throw new Error('Unsupported user role column definition');
  }
  await validateBeforeAlter?.(connection);
  await executeMigrationSql(connection, sql);
}

async function assertRoleContractionSafe(connection: DbConnection) {
  const [legacy] = await queryRows<{ present: number }>(
    connection,
    sql`SELECT 1 AS present FROM user WHERE role = 'SuperUser' LIMIT 1`,
  );
  if (legacy) {
    throw new Error('Legacy user roles still present; stop database writers before migrating');
  }

  // Strict mode also makes ALTER fail if an old writer races past the preceding check.
  const [session] = await queryRows<{ sqlMode: string }>(
    connection,
    sql`SELECT @@SESSION.sql_mode AS sqlMode`,
  );
  if (!/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(session?.sqlMode ?? '')) {
    throw new Error('Strict SQL mode required to narrow the user role column');
  }
}

async function validateUserBaseline(connection: DbConnection, columns: Set<string>) {
  if (REQUIRED_USER_COLUMNS.some((name) => !columns.has(name))) {
    throw new Error('Unsupported legacy schema: required user columns missing');
  }

  const uniqueColumns = await getSingleUniqueColumns(connection);
  const missing = REQUIRED_UNIQUE_COLUMNS.find((column) => !uniqueColumns.has(column));

  if (missing) {
    throw new Error(`Unsupported legacy schema: missing single-column unique index on ${missing}`);
  }
}

/**
 * Returns the columns covered by a full-length, single-column unique index.
 */
async function getSingleUniqueColumns(connection: DbConnection): Promise<Set<string>> {
  const rows: IndexRow[] = await queryRows(connection, sql`SHOW INDEX FROM user`);

  const columnsPerIndex: Map<string, number> = new Map();
  for (const { Key_name: key } of rows) {
    columnsPerIndex.set(key, (columnsPerIndex.get(key) ?? 0) + 1);
  }

  return new Set(
    rows
      .filter(
        (row) =>
          columnsPerIndex.get(row.Key_name) === 1 &&
          Number(row.Non_unique) === 0 &&
          Number(row.Seq_in_index) === 1 &&
          (row.Sub_part ?? null) === null,
      )
      .map((row) => row.Column_name),
  );
}

async function validateFinalSchema(connection: DbConnection, migrations: Migration[]) {
  const columns = await getUserColumns(connection);
  await validateUserBaseline(connection, columns);

  if (Object.keys(TIMESTAMP_COLUMNS).some((name) => !columns.has(name))) {
    throw new Error('User schema timestamps missing');
  }

  const requiresAuthVersion = migrations.some(({ version }) => version === AUTH_VERSION_MIGRATION);
  if (requiresAuthVersion && !columns.has('auth_version')) {
    throw new Error('User schema auth_version missing');
  }

  const requiresFinalRole = migrations.some(({ version }) => version === FINAL_ROLE_MIGRATION);
  if (requiresFinalRole && !matchesRoleColumn(await getRoleColumn(connection), FINAL_ROLE_COLUMN)) {
    throw new Error('User schema Member role missing');
  }

  const requiresRoleIndex = migrations.some(({ version }) => version === ROLE_INDEX_MIGRATION);
  if (requiresRoleIndex && !matchesRoleIndex(await getRoleIndex(connection))) {
    throw new Error('User schema role index missing or invalid');
  }
}

async function getUserColumns(connection: DbConnection): Promise<Set<string>> {
  const rows: ColumnRow[] = await queryRows(
    connection,
    sql`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'`,
  );
  return new Set(rows.map(({ name }) => name));
}
