import mysql from 'mysql2/promise';

import HttpException from '../utils/HttpException.utils.js';

const MYSQL_ERROR_MAPPERS = {
  ER_DUP_ENTRY(error) {
    if (error.message.includes('uq_user_email')) {
      return new HttpException(409, 'Email is already registered');
    }
    if (error.message.includes('uq_user_username')) {
      return new HttpException(409, 'Username is already taken');
    }
    return new HttpException(409, 'Resource already exists');
  },
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: () => new HttpException(422, 'Invalid field value'),
  ER_NO_REFERENCED_ROW_2: () => new HttpException(422, 'Referenced resource does not exist'),
};

function mapDatabaseError(error) {
  const mapper = MYSQL_ERROR_MAPPERS[error?.code];
  return mapper ? mapper(error) : error;
}

export function createDatabase(config, { createPool = mysql.createPool } = {}) {
  const pool = createPool(config);

  async function execute(sql, params = []) {
    try {
      const [rows] = await pool.execute(sql, params);
      return rows;
    } catch (error) {
      throw mapDatabaseError(error);
    }
  }

  return {
    async ready() {
      const connection = await pool.getConnection();
      try {
        await connection.ping();
      } finally {
        connection.release();
      }
    },

    query: execute,

    async withTransaction(callback) {
      const connection = await pool.getConnection();
      let result;
      let transactionError;
      let failed = false;

      try {
        await connection.beginTransaction();
        result = await callback({
          query: async (sql, params = []) => {
            const [rows] = await connection.execute(sql, params);
            return rows;
          },
        });
        await connection.commit();
      } catch (error) {
        await connection.rollback().catch(() => {});
        transactionError = mapDatabaseError(error);
        failed = true;
      } finally {
        connection.release();
      }

      if (failed) throw transactionError;
      return result;
    },

    close() {
      return pool.end();
    },
  };
}
