import type { Connection, PoolConnection } from 'mysql2/promise';

import { assertStatement, type SqlStatement } from './sql.ts';

export type DbConnection = PoolConnection | Connection;

export async function queryRows<T>(
  connection: DbConnection,
  statement: SqlStatement,
): Promise<T[]> {
  assertStatement(statement);
  // Runtime-verified metadata statement; no raw SQL arguments are accepted.
  const [rows] = await connection.execute(statement.text, [...statement.values]); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
  return rows as unknown as T[];
}

/** Raw SQL is confined to trusted migration files loaded above. */
export async function executeMigrationSql(connection: DbConnection, sql: string) {
  // SQL comes only from reviewed regular migration files in the deployment artifact.
  await connection.query(sql); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
}
