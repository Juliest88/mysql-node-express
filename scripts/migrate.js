import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import mysql from 'mysql2/promise';
import { loadConfig } from '../src/config/index.js';

const config = loadConfig().db;
const {
  waitForConnections: _wait,
  connectionLimit: _limit,
  queueLimit: _queue,
  ...options
} = config;
const connection = await mysql.createConnection(options);
const sql = readFileSync(new URL('../src/db/migrations/001-users.sql', import.meta.url), 'utf8');
const checksum = createHash('sha256').update(sql).digest('hex');
const lock = `schema:${config.database}`;
try {
  const [[{ acquired }]] = await connection.query('SELECT GET_LOCK(?, 30) AS acquired', [lock]);
  if (acquired !== 1) throw new Error('Migration lock unavailable');
  await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version VARCHAR(100) PRIMARY KEY, checksum CHAR(64) NOT NULL,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  )`);
  const [rows] = await connection.execute(
    'SELECT checksum FROM schema_migrations WHERE version = ?',
    ['001-users'],
  );
  if (rows.length) {
    if (rows[0].checksum !== checksum) throw new Error('Migration checksum mismatch');
  } else {
    const [existing] = await connection.execute(
      'SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
      ['user'],
    );
    if (existing.length) {
      const required = [
        'id',
        'username',
        'password',
        'first_name',
        'last_name',
        'email',
        'role',
        'age',
        'created_at',
        'updated_at',
      ];
      if (required.some((name) => !existing.some((column) => column.name === name))) {
        throw new Error(
          'Existing user schema differs; review and migrate explicitly before baselining',
        );
      }
    } else {
      await connection.query(sql);
    }
    await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
      '001-users',
      checksum,
    ]);
  }
  console.log('Schema baseline recorded.');
} finally {
  await connection.query('SELECT RELEASE_LOCK(?)', [lock]).catch(() => {});
  await connection.end();
}
