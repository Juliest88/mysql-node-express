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
import {
  validateAuditSchema,
  validateAuthVersion,
  validateRefreshSchema,
} from './migrate.verify.ts';
import { sql } from './sql.ts';

type MigrationHandler = (connection: DbConnection, sql: string) => Promise<void>;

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

async function assertFinalRoleColumn(connection: DbConnection) {
  if (!matchesRoleColumn(await getRoleColumn(connection), FINAL_ROLE_COLUMN)) {
    throw new Error('User schema Member role missing');
  }
}

async function assertRoleIndex(connection: DbConnection) {
  if (!matchesRoleIndex(await getRoleIndex(connection))) {
    throw new Error('User schema role index missing or invalid');
  }
}

/** Everything a migration needs beyond running its SQL file. */
type MigrationRules = {
  /** Replaces plain execution of the SQL file. */
  apply?: MigrationHandler;
  /** Columns the final schema must have; checked before any verify. */
  requiredColumns?: readonly string[];
  /** Runs before recording the migration and again on the final schema. */
  verify?: (connection: DbConnection) => Promise<void>;
  /** Runs on the final schema only, after every verify. */
  verifyFinal?: (connection: DbConnection) => Promise<void>;
};

export const MIGRATION_REGISTRY: Partial<Record<string, MigrationRules>> = {
  '001-users': { apply: applyUsersBaseline },
  '002-auth-version': {
    apply: applyAuthVersionMigration,
    requiredColumns: ['auth_version'],
    verify: validateAuthVersion,
  },
  '003-refresh-tokens': { verify: validateRefreshSchema },
  '004-expand-user-role': {
    apply: (connection, sql) =>
      applyRoleColumnMigration(connection, sql, LEGACY_ROLE_COLUMN, EXPANDED_ROLE_COLUMN),
  },
  '006-contract-user-role': {
    apply: (connection, sql) =>
      applyRoleColumnMigration(
        connection,
        sql,
        EXPANDED_ROLE_COLUMN,
        FINAL_ROLE_COLUMN,
        assertRoleContractionSafe,
      ),
    verifyFinal: assertFinalRoleColumn,
  },
  '007-index-user-role': { apply: applyRoleIndexMigration, verifyFinal: assertRoleIndex },
  '008-audit-events': { verify: validateAuditSchema },
};
