import mysql from 'mysql2/promise';
import { loadConfig } from '../src/config/index.js';
import { migrate } from '../src/db/migrate.js';

const {
  waitForConnections: _wait,
  connectionLimit: _limit,
  queueLimit: _queue,
  ...options
} = loadConfig().db;
if (process.env.NODE_ENV === 'production' && !process.env.DB_MIGRATION_USER) {
  throw new Error('A separate DB_MIGRATION_USER is required in production');
}
if (process.env.DB_MIGRATION_USER && !process.env.DB_MIGRATION_PASSWORD) {
  throw new Error('DB_MIGRATION_PASSWORD is required for the migration account');
}
const connection = await mysql.createConnection({
  ...options,
  user: process.env.DB_MIGRATION_USER || options.user,
  password: process.env.DB_MIGRATION_PASSWORD || options.password,
});
try {
  await migrate(connection, options.database);
  console.log('Schema migrations complete.');
} finally {
  await connection.end();
}
