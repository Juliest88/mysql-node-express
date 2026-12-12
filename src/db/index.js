import mysql from 'mysql2/promise';

import { DEFAULT_DB_OPERATION_TIMEOUT_MS } from '../config/index.js';
import HttpException from '../utils/HttpException.utils.js';

/** @typedef {import('mysql2/promise').PoolOptions} PoolOptions */
/** @typedef {import('mysql2/promise').Pool} Pool */
export const DB_SCHEMA_NOT_READY = 'DB_SCHEMA_NOT_READY';
const DB_ACQUIRE_TIMEOUT = 'DB_ACQUIRE_TIMEOUT';
const DB_COMMAND_TIMEOUT = 'DB_COMMAND_TIMEOUT';
const SCHEMA_PROBE = 'SELECT auth_version FROM user LIMIT 0';
/** @typedef {import('mysql2/promise').PoolConnection} PoolConnection */
/** @typedef {import('mysql2/promise').QueryResult} QueryResult */
/** @typedef {import('mysql2/promise').ExecuteValues} ExecuteValues */
/** @typedef {(sql: string, params?: unknown[]) => Promise<QueryResult>} QueryFn */

const DUPLICATE_KEY_MESSAGES = Object.freeze({
  uq_user_email: 'Email is already registered',
  uq_user_username: 'Username is already taken',
});

/** @type {Readonly<Record<string, (error: Error) => HttpException>>} */
const MYSQL_ERROR_MAPPERS = Object.freeze({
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
 * @param {unknown} error
 * @returns {unknown}
 */
function mapDatabaseError(error) {
  const code = /** @type {{ code?: string } | null} */ (error)?.code;
  const mapper = code ? MYSQL_ERROR_MAPPERS[code] : undefined;
  return mapper ? mapper(/** @type {Error} */ (error)) : error;
}

/**
 * @param {string} code
 * @param {string} [message]
 * @param {unknown} [cause]
 */
function unavailable(code, message = 'Service unavailable', cause) {
  return Object.assign(new HttpException(503, message, undefined, { cause }), { code });
}

/**
 * Bounds the caller's wait. The owner of the resource is responsible for cleanup.
 *
 * @template T
 * @param {Promise<T>} operation
 * @param {number} timeoutMs
 * @param {string} code
 * @returns {Promise<T>}
 */
async function withDeadline(operation, timeoutMs, code) {
  /** @type {ReturnType<typeof setTimeout>} */
  let timer;
  try {
    return await Promise.race([
      operation,
      new Promise((_, reject) => {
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
 * @param {Pool} pool
 * @param {number} timeoutMs
 */
async function acquireConnection(pool, timeoutMs) {
  const pending = pool.getConnection();
  try {
    return await withDeadline(pending, timeoutMs, DB_ACQUIRE_TIMEOUT);
  } catch (error) {
    if (error?.code === DB_ACQUIRE_TIMEOUT) {
      void pending.then((connection) => connection.release()).catch(() => {});
    }
    throw error;
  }
}

/**
 * A timed-out command may still be in flight. Never return its connection to the pool.
 *
 * @param {PoolConnection} connection
 * @param {number} timeoutMs
 */
function createLease(connection, timeoutMs) {
  let discarded = false;

  function discard() {
    if (discarded) return;
    discarded = true;
    connection.destroy();
  }

  /**
   * @template T
   * @param {() => Promise<T>} operation
   */
  async function run(operation) {
    if (discarded) throw unavailable(DB_COMMAND_TIMEOUT);
    try {
      return await withDeadline(operation(), timeoutMs, DB_COMMAND_TIMEOUT);
    } catch (error) {
      if (error?.code === DB_COMMAND_TIMEOUT) discard();
      throw error;
    }
  }

  return {
    run,
    discard,
    release() {
      if (!discarded) connection.release();
    },
    /** @type {QueryFn} */
    async query(sql, params = []) {
      const [rows] = await run(() =>
        connection.execute(sql, /** @type {ExecuteValues} */ (params)),
      );
      return rows;
    },
  };
}

/**
 * @param {PoolOptions} config
 * @param {{ createPool?: (options: PoolOptions) => Pool, timeoutMs?: number }} [options]
 */
export function createDatabase(
  config,
  { createPool = mysql.createPool, timeoutMs = DEFAULT_DB_OPERATION_TIMEOUT_MS } = {},
) {
  const pool = createPool(config);

  /**
   * @template T
   * @param {(connection: PoolConnection, lease: ReturnType<typeof createLease>) => Promise<T>} work
   */
  async function withConnection(work) {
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
        if (['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(error?.code)) {
          throw unavailable(
            DB_SCHEMA_NOT_READY,
            'Database schema is not ready; run make migrate',
            error,
          );
        }
        throw error;
      }
    },

    /** @type {QueryFn} */
    async query(sql, params) {
      try {
        return await withConnection((_connection, lease) => lease.query(sql, params));
      } catch (error) {
        throw mapDatabaseError(error);
      }
    },

    /**
     * @template T
     * @param {(tx: { query: QueryFn }) => Promise<T>} callback
     * @returns {Promise<T>}
     */
    withTransaction(callback) {
      return withConnection(async (connection, lease) => {
        try {
          await lease.run(() => connection.beginTransaction());
          const result = await callback({ query: lease.query });
          await lease.run(() => connection.commit());
          return result;
        } catch (error) {
          try {
            await lease.run(() => connection.rollback());
          } catch {
            // Preserve the original error, but never reuse a connection with unknown state.
            lease.discard();
          }
          throw mapDatabaseError(error);
        }
      });
    },

    close() {
      return pool.end();
    },
  };
}
