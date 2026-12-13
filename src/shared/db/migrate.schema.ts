import { isInteger, isRecord } from '../utils/database-results.ts';
import { type DbConnection, queryRows } from './migrate.execute.ts';
import { sql } from './sql.ts';

type ColumnRow = { name: string };
type RoleColumnRow = { type: string; defaultValue: string | null; nullable: string };

interface IndexRow {
  Key_name: string;
  Column_name: string | null;
  Non_unique: number | string;
  Seq_in_index: number | string;
  Sub_part: number | string | null;
  Collation: string | null;
  Index_type: string;
  Visible: string;
}

function isColumnRow(row: unknown): row is ColumnRow {
  return isRecord(row) && typeof row.name === 'string' && row.name.length > 0;
}

function isRoleColumnRow(row: unknown): row is RoleColumnRow {
  return (
    isRecord(row) &&
    typeof row.type === 'string' &&
    (typeof row.defaultValue === 'string' || row.defaultValue === null) &&
    typeof row.nullable === 'string'
  );
}

function isIndexNumber(value: unknown): value is number | string {
  return (
    isInteger(value) ||
    (typeof value === 'string' && /^\d+$/.test(value) && isInteger(Number(value)))
  );
}

function isIndexRow(row: unknown): row is IndexRow {
  return (
    isRecord(row) &&
    typeof row.Key_name === 'string' &&
    (typeof row.Column_name === 'string' || row.Column_name === null) &&
    isIndexNumber(row.Non_unique) &&
    Number(row.Non_unique) <= 1 &&
    isIndexNumber(row.Seq_in_index) &&
    Number(row.Seq_in_index) > 0 &&
    (row.Sub_part === null || (isIndexNumber(row.Sub_part) && Number(row.Sub_part) > 0)) &&
    (typeof row.Collation === 'string' || row.Collation === null) &&
    typeof row.Index_type === 'string' &&
    typeof row.Visible === 'string'
  );
}

export type RoleColumnShape = Pick<RoleColumnRow, 'type' | 'defaultValue'>;

const ROLE_INDEX_COLUMNS = ['role', 'id'];

export const FINAL_ROLE_COLUMN = { type: "enum('Admin','Member')", defaultValue: 'Member' };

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

export function getRoleIndex(connection: DbConnection): Promise<IndexRow[]> {
  return queryRows(
    connection,
    sql`SHOW INDEX FROM user WHERE Key_name = 'ix_user_role_id'`,
    isIndexRow,
  );
}

export function matchesRoleIndex(rows: IndexRow[]): boolean {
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

export async function getRoleColumn(connection: DbConnection) {
  const rows = await queryRows(
    connection,
    sql`SELECT COLUMN_TYPE AS type, COLUMN_DEFAULT AS defaultValue, IS_NULLABLE AS nullable
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'role'`,
    isRoleColumnRow,
  );
  if (rows.length > 1) throw new TypeError('Unexpected database row result');
  return rows[0];
}

export function matchesRoleColumn(column: RoleColumnRow | undefined, expected: RoleColumnShape) {
  return (
    column?.type === expected.type &&
    column.defaultValue === expected.defaultValue &&
    column.nullable === 'NO'
  );
}

export async function validateUserBaseline(connection: DbConnection, columns: Set<string>) {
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
  const rows: IndexRow[] = await queryRows(connection, sql`SHOW INDEX FROM user`, isIndexRow);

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
          row.Sub_part === null,
      )
      .map((row) => row.Column_name)
      .filter((name) => name !== null),
  );
}

export async function getUserColumns(connection: DbConnection): Promise<Set<string>> {
  const rows: ColumnRow[] = await queryRows(
    connection,
    sql`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'`,
    isColumnRow,
  );
  return new Set(rows.map(({ name }) => name));
}
