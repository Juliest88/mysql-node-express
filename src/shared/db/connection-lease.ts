import type { ExecuteValues, Pool, PoolConnection } from 'mysql2/promise';

import type { DependencyMetrics } from '../utils/dependency-metrics.utils.ts';
import {
  DB_ACQUIRE_TIMEOUT,
  DB_COMMAND_TIMEOUT,
  getErrorCode,
  unavailable,
} from './database-errors.ts';
import { withDeadline } from './deadline.ts';
import { assertStatement, type SqlStatement } from './sql.ts';

/**
 * A pool request cannot be cancelled. If its connection arrives late,
 * return it unused; errors on late cleanup must not become unhandled rejections.
 */
export async function acquireConnection(
  pool: Pool,
  timeoutMs: number,
  metrics?: DependencyMetrics,
) {
  const pending = pool.getConnection();
  try {
    return await withDeadline(pending, timeoutMs, DB_ACQUIRE_TIMEOUT);
  } catch (error) {
    if (getErrorCode(error) === DB_ACQUIRE_TIMEOUT) {
      metrics?.acquisitionTimedOut();
      void pending
        .then((connection) => {
          connection.release();
          metrics?.lateConnectionReleased();
        })
        .catch(() => {});
    }
    // mysql2 reports a full pool queue without a driver code.
    if (
      error instanceof Error &&
      getErrorCode(error) === undefined &&
      error.message === 'Queue limit reached.'
    ) {
      throw unavailable('DB_UNAVAILABLE', 'Database unavailable', error);
    }
    throw error;
  }
}

/**
 * A timed-out command may still be in flight. Never return its connection to the pool.
 */
export function createLease(connection: PoolConnection, timeoutMs: number) {
  let discarded = false;

  function discard() {
    if (discarded) return;
    discarded = true;
    connection.destroy();
  }

  async function run<T>(operation: () => Promise<T>) {
    if (discarded) throw unavailable(DB_COMMAND_TIMEOUT);
    try {
      return await withDeadline(operation(), timeoutMs, DB_COMMAND_TIMEOUT);
    } catch (error) {
      if (getErrorCode(error) === DB_COMMAND_TIMEOUT) discard();
      throw error;
    }
  }

  return {
    run,
    discard,
    release() {
      if (!discarded) connection.release();
    },

    async query(statement: SqlStatement) {
      assertStatement(statement);
      const [rows] = await run(
        () =>
          // Registered immutable statement; values are bound by mysql2.
          connection.execute(statement.text, [...statement.values] as ExecuteValues), // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
      );
      return rows;
    },
  };
}

export type ConnectionLease = ReturnType<typeof createLease>;
