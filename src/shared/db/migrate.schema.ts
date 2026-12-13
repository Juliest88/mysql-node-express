import { type DbConnection, queryRows } from './migrate.execute.ts';
import { sql } from './sql.ts';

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
  return queryRows(connection, sql`SHOW INDEX FROM user WHERE Key_name = 'ix_user_role_id'`);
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
  const [column] = await queryRows<RoleColumnRow>(
    connection,
    sql`SELECT COLUMN_TYPE AS type, COLUMN_DEFAULT AS defaultValue, IS_NULLABLE AS nullable
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'role'`,
  );
  return column;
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

export async function getUserColumns(connection: DbConnection): Promise<Set<string>> {
  const rows: ColumnRow[] = await queryRows(
    connection,
    sql`SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'`,
  );
  return new Set(rows.map(({ name }) => name));
}
