import mysql from 'mysql2/promise';
import HttpException from '../utils/HttpException.utils.js';

export function createDatabase(config) {
  const pool = mysql.createPool(config);
  return {
    async ready() { await pool.query('SELECT 1'); },
    async query(sql, params = []) {
      try { const [rows] = await pool.execute(sql, params); return rows; }
      catch (error) {
        if (error.code === 'ER_DUP_ENTRY') throw new HttpException(409, 'User already exists');
        if (error.code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD') throw new HttpException(422, 'Invalid field value');
        throw error;
      }
    },
    close: () => pool.end(),
  };
}
