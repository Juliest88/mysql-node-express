import type { Pool, PoolConnection, PoolOptions, QueryResult } from 'mysql2/promise';
import mysql from 'mysql2/promise';

import { DEFAULT_DB_OPERATION_TIMEOUT_MS } from '../../config/index.ts';
import type { DependencyMetrics } from '../utils/dependency-metrics.utils.ts';
import { acquireConnection, type ConnectionLease, createLease } from './connection-lease.ts';
import {
  DB_COMMAND_TIMEOUT,
  getErrorCode,
  mapDatabaseError,
  mapSchemaError,
} from './database-errors.ts';
import { withDeadline } from './deadline.ts';
import { assertSchemaReady } from './schema-readiness.ts';
import { assertStatement, type SqlStatement } from './sql.ts';

export { DB_SCHEMA_NOT_READY } from './database-errors.ts';

type QueryFn = (statement: SqlStatement) => Promise<QueryResult>;

type CreateDatabaseOptions = {
  createPool?: (options: PoolOptions) => Pool;
  timeoutMs?: number;
  metrics?: DependencyMetrics;
};

async function runTransaction<T>(
  connection: PoolConnection,
  lease: ConnectionLease,
  callback: (tx: { query: QueryFn }) => Promise<T>,
): Promise<T> {
  try {
    await lease.run(() => connection.beginTransaction());
    const result = await callback({ query: lease.query });
    // A commit timeout leaves the outcome unknown. Do not retry the transaction here.
    await lease.run(() => connection.commit());
    return result;
  } catch (error) {
    // If rollback fails, never reuse a connection with unknown state.
    await lease.run(() => connection.rollback()).catch(() => lease.discard());
    throw mapDatabaseError(error);
  }
}

export function createDatabase(
  config: PoolOptions,
  {
    createPool = mysql.createPool,
    timeoutMs = DEFAULT_DB_OPERATION_TIMEOUT_MS,
    metrics,
  }: CreateDatabaseOptions = {},
) {
  const pool = createPool({ ...config, multipleStatements: false });

  async function withConnection<T>(
    work: (connection: PoolConnection, lease: ConnectionLease) => Promise<T>,
  ) {
    const acquire = () => acquireConnection(pool, timeoutMs, metrics);
    const connection = await (
      metrics ? metrics.observe('mysql_acquire', acquire) : acquire()
    ).catch((error: unknown) => {
      throw mapDatabaseError(error);
    });
    const lease = createLease(connection, timeoutMs);
    try {
      return await work(connection, lease);
    } finally {
      lease.release();
    }
  }

  return {
    async ready() {
      try {
        await withConnection((_connection, lease) => assertSchemaReady(lease.query));
      } catch (error) {
        throw mapSchemaError(error);
      }
    },

    async query(statement: SqlStatement) {
      assertStatement(statement);
      try {
        // Forward only the runtime-verified statement to the prepared executor.
        return await withConnection((_connection, lease) => lease.query(statement)); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
      } catch (error) {
        throw mapDatabaseError(error);
      }
    },

    withTransaction<T>(callback: (tx: { query: QueryFn }) => Promise<T>): Promise<T> {
      return withConnection(async (connection, lease) => {
        try {
          return await withDeadline(
            runTransaction(connection, lease, callback),
            timeoutMs,
            DB_COMMAND_TIMEOUT,
          );
        } catch (error) {
          if (getErrorCode(error) === DB_COMMAND_TIMEOUT) lease.discard();
          throw error;
        }
      });
    },

    close() {
      return pool.end();
    },
  };
}
