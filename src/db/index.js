import mysql from 'mysql2/promise';

import HttpException from '../utils/HttpException.utils.js';

/** @typedef {import('mysql2/promise').PoolOptions} PoolOptions */
/** @typedef {import('mysql2/promise').Pool} Pool */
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
 * Runs a statement on a pool or a single connection and returns its rows.
 *
 * @param {Pool | PoolConnection} executor
 * @param {string} sql
 * @param {unknown[]} [params]
 * @returns {Promise<QueryResult>}
 */
async function executeRows(executor, sql, params = []) {
  const [rows] = await executor.execute(sql, /** @type {ExecuteValues} */ (params));
  return rows;
}

/**
 * Creates the MySQL connection pool adapter with readiness checks, query execution,
 * transaction management, and graceful shutdown.
 *
 * @param {PoolOptions} config
 * @param {{ createPool?: (options: PoolOptions) => Pool }} [options]
 */
export function createDatabase(config, { createPool = mysql.createPool } = {}) {
  const pool = createPool(config);

  /**
   * @template T
   * @param {(connection: PoolConnection) => Promise<T>} work
   * @returns {Promise<T>}
   */
  async function withConnection(work) {
    const connection = await pool.getConnection();
    try {
      return await work(connection);
    } finally {
      connection.release();
    }
  }

  return {
    ready() {
      return withConnection((connection) => connection.ping());
    },

    /** @type {QueryFn} */
    async query(sql, params) {
      try {
        return await executeRows(pool, sql, params);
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
      return withConnection(async (connection) => {
        try {
          await connection.beginTransaction();
          const result = await callback({
            query: (sql, params) => executeRows(connection, sql, params),
          });
          await connection.commit();
          return result;
        } catch (error) {
          // A failed rollback must not hide the original error.
          await connection.rollback().catch(() => {});
          throw mapDatabaseError(error);
        }
      });
    },

    close() {
      return pool.end();
    },
  };
}
