import type { ExecuteValues, Pool, PoolConnection, PoolOptions, QueryResult } from 'mysql2/promise';
import mysql from 'mysql2/promise';

import { DEFAULT_DB_OPERATION_TIMEOUT_MS } from '../config/index.ts';
import HttpException from '../utils/HttpException.utils.ts';

export type { PoolOptions };
export type { Pool };
export type { PoolConnection };
export type { QueryResult };
export type { ExecuteValues };
export type QueryFn = (sql: string, params?: unknown[]) => Promise<QueryResult>;

export const DB_SCHEMA_NOT_READY = 'DB_SCHEMA_NOT_READY';
const DB_ACQUIRE_TIMEOUT = 'DB_ACQUIRE_TIMEOUT';
const DB_COMMAND_TIMEOUT = 'DB_COMMAND_TIMEOUT';
const SCHEMA_PROBE =
  'SELECT user.auth_version, refresh_tokens.token_hash FROM user CROSS JOIN refresh_tokens LIMIT 0';

const SCHEMA_ERROR_CODES: ReadonlySet<unknown> = new Set([
  'ER_BAD_FIELD_ERROR',
  'ER_NO_SUCH_TABLE',
]);

const DUPLICATE_KEY_MESSAGES = Object.freeze({
  uq_user_email: 'Email is already registered',
  uq_user_username: 'Username is already taken',
});

const MYSQL_ERROR_MAPPERS: Readonly<Record<string, (error: Error) => HttpException>> =
  Object.freeze({
    ER_DUP_ENTRY(error) {
      const match = Object.entries(DUPLICATE_KEY_MESSAGES).find(([key]) =>
        error.message.includes(key),
      );
      return new HttpException(409, match?.[1] ?? 'Resource already exists');
    },
    ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: () => new HttpException(422, 'Invalid field value'),
    ER_NO_REFERENCED_ROW_2: () => new HttpException(422, 'Referenced resource does not exist'),
  });

/**
 * Translates known MySQL driver error codes into domain HttpExceptions.
 *
 */
function mapDatabaseError(error: unknown): unknown {
  const code = (error as { code?: string } | null)?.code;
  const mapper = code ? MYSQL_ERROR_MAPPERS[code] : undefined;
  return mapper ? mapper(error as Error) : error;
}

function unavailable(code: string, message: string = 'Service unavailable', cause?: unknown) {
  return Object.assign(new HttpException(503, message, undefined, { cause }), { code });
}

function mapSchemaError(error: unknown) {
  const code = (error as { code?: unknown } | null)?.code;
  if (!SCHEMA_ERROR_CODES.has(code)) return error;

  return unavailable(DB_SCHEMA_NOT_READY, 'Database schema is not ready; run make migrate', error);
}

/**
 * Bounds the caller's wait. The owner of the resource is responsible for cleanup.
 *
 */
async function withDeadline<T>(operation: Promise<T>, timeoutMs: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable(code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A pool request cannot be cancelled. If its connection arrives late,
 * return it unused; errors on late cleanup must not become unhandled rejections.
 *
 */
async function acquireConnection(pool: Pool, timeoutMs: number) {
  const pending = pool.getConnection();
  try {
    return await withDeadline(pending, timeoutMs, DB_ACQUIRE_TIMEOUT);
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === DB_ACQUIRE_TIMEOUT) {
      void pending.then((connection) => connection.release()).catch(() => {});
    }
    throw error;
  }
}

/**
 * A timed-out command may still be in flight. Never return its connection to the pool.
 *
 */
function createLease(connection: PoolConnection, timeoutMs: number) {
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
      if ((error as { code?: unknown } | null)?.code === DB_COMMAND_TIMEOUT) discard();
      throw error;
    }
  }

  return {
    run,
    discard,
    release() {
      if (!discarded) connection.release();
    },

    async query(sql: string, params: unknown[] = []) {
      const [rows] = await run(() => connection.execute(sql, params as ExecuteValues));
      return rows;
    },
  };
}

async function runTransaction<T>(
  connection: PoolConnection,
  lease: ReturnType<typeof createLease>,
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
  }: { createPool?: (options: PoolOptions) => Pool; timeoutMs?: number } = {},
) {
  const pool = createPool(config);

  async function withConnection<T>(
    work: (connection: PoolConnection, lease: ReturnType<typeof createLease>) => Promise<T>,
  ) {
    const connection = await acquireConnection(pool, timeoutMs);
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
        await withConnection((_connection, lease) => lease.query(SCHEMA_PROBE));
      } catch (error) {
        throw mapSchemaError(error);
      }
    },

    async query(sql: string, params?: unknown[]) {
      try {
        return await withConnection((_connection, lease) => lease.query(sql, params));
      } catch (error) {
        throw mapDatabaseError(error);
      }
    },

    withTransaction<T>(callback: (tx: { query: QueryFn }) => Promise<T>): Promise<T> {
      return withConnection((connection, lease) => runTransaction(connection, lease, callback));
    },

    close() {
      return pool.end();
    },
  };
}
