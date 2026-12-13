import { isRecord } from '../utils/database-results.ts';
import { type DbConnection, executeMigrationSql, queryRows } from './migrate.execute.ts';
import {
  FINAL_ROLE_COLUMN,
  getRoleColumn,
  getRoleIndex,
  getUserColumns,
  matchesRoleColumn,
  matchesRoleIndex,
  type RoleColumnShape,
  validateUserBaseline,
} from './migrate.schema.ts';
import { sql } from './sql.ts';

type MigrationHandler = (connection: DbConnection, sql: string) => Promise<void>;

export const AUTH_VERSION_MIGRATION = '002-auth-version';
export const FINAL_ROLE_MIGRATION = '006-contract-user-role';
export const ROLE_INDEX_MIGRATION = '007-index-user-role';

const LEGACY_ROLE_COLUMN = { type: "enum('Admin','SuperUser')", defaultValue: 'SuperUser' };
const EXPANDED_ROLE_COLUMN = {
  type: "enum('Admin','SuperUser','Member')",
  defaultValue: 'SuperUser',
};

const TIMESTAMP_COLUMN_STATEMENTS = Object.freeze({
  created_at: 'ALTER TABLE user ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
  updated_at:
    'ALTER TABLE user ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
});

export const TIMESTAMP_COLUMN_NAMES = Object.keys(TIMESTAMP_COLUMN_STATEMENTS);

/** Migrations that need more than running their SQL file. */
export const MIGRATION_HANDLERS: Partial<Record<string, MigrationHandler>> = {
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

async function applyUsersBaseline(connection: DbConnection, sql: string) {
  let columns = await getUserColumns(connection);
  if (!columns.size) {
    await executeMigrationSql(connection, sql);
    columns = await getUserColumns(connection);
  }

  await validateUserBaseline(connection, columns);

  for (const [name, statement] of Object.entries(TIMESTAMP_COLUMN_STATEMENTS)) {
    if (!columns.has(name)) {
      await connection.query(statement);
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

async function applyRoleIndexMigration(connection: DbConnection, sql: string) {
  // DDL may already be committed if recording migration history was interrupted.
  const index = await getRoleIndex(connection);
  if (!index.length) {
    await executeMigrationSql(connection, sql);
  } else if (!matchesRoleIndex(index)) {
    throw new Error('Unsupported user role index definition');
  }
}

async function applyRoleColumnMigration(
  connection: DbConnection,
  sql: string,
  before: RoleColumnShape,
  after: RoleColumnShape,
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
  const [legacy] = await queryRows(
    connection,
    sql`SELECT 1 AS present FROM user WHERE role = 'SuperUser' LIMIT 1`,
    (row): row is { present: 1 } => isRecord(row) && row.present === 1,
  );
  if (legacy) {
    throw new Error('Legacy user roles still present; stop database writers before migrating');
  }

  // Strict mode also makes ALTER fail if an old writer races past the preceding check.
  const sessions = await queryRows(
    connection,
    sql`SELECT @@SESSION.sql_mode AS sqlMode`,
    (row): row is { sqlMode: string } => isRecord(row) && typeof row.sqlMode === 'string',
  );
  if (
    sessions.length > 1 ||
    !/(?:^|,)STRICT_(?:ALL|TRANS)_TABLES(?:,|$)/.test(sessions[0]?.sqlMode ?? '')
  ) {
    throw new Error('Strict SQL mode required to narrow the user role column');
  }
}
