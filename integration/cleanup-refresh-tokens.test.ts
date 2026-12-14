import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RowDataPacket } from 'mysql2/promise';
import mysql from 'mysql2/promise';

import { runRefreshTokenCleanup } from '../scripts/database/cleanup-refresh-tokens.ts';
import { loadDatabaseConfig } from '../src/config/index.ts';

test(
  'cleanup preserves live refresh tokens and processes expired rows in bounded batches',
  {
    skip: process.env.DB_DATABASE !== 'test_db' || process.env.DB_HOST !== '127.0.0.1',
  },
  async () => {
    const { db } = loadDatabaseConfig();
    const connection = await mysql.createConnection({
      host: db.host,
      port: db.port,
      user: db.user,
      password: db.password,
      database: db.database,
      connectTimeout: db.connectTimeout,
      ...('ssl' in db ? { ssl: db.ssl } : { serverPublicKey: db.serverPublicKey }),
    });
    try {
      // Private to this connection; shadows the real table without changing it.
      await connection.query(`
      CREATE TEMPORARY TABLE refresh_tokens (
        token_hash BINARY(32) NOT NULL PRIMARY KEY,
        family_id BINARY(16) NOT NULL,
        user_id INT UNSIGNED NOT NULL,
        auth_version INT UNSIGNED NOT NULL,
        expires_at DATETIME(6) NOT NULL,
        used TINYINT UNSIGNED NOT NULL,
        INDEX ix_refresh_expiration (expires_at)
      ) ENGINE = InnoDB
    `);
      await connection.query(`
      INSERT INTO refresh_tokens (token_hash, family_id, user_id, auth_version, expires_at, used)
      VALUES (UNHEX(LPAD('10', 64, '0')), UNHEX(LPAD('1', 32, '0')), 1, 1, '2000-01-01', 0),
             (UNHEX(LPAD('20', 64, '0')), UNHEX(LPAD('2', 32, '0')), 1, 1, '2000-01-02', 1),
             (UNHEX(LPAD('30', 64, '0')), UNHEX(LPAD('3', 32, '0')), 1, 1, '2099-01-01', 1),
             (UNHEX(LPAD('40', 64, '0')), UNHEX(LPAD('4', 32, '0')), 1, 1, '2099-01-01', 0)
    `);

      const cleanupOne = () =>
        runRefreshTokenCleanup(['--batch-size', '1', '--max-batches', '1'], () => ({
          query: async (statement) =>
            (await connection.execute(statement.text, [...statement.values]))[0],
          close: async () => {}, // Keep this connection open to inspect its temporary table.
        }));
      assert.deepEqual(await cleanupOne(), { deleted: 1, batches: 1, limitReached: true });
      const remaining = async () => {
        const [rows] = await connection.query<RowDataPacket[]>(
          'SELECT RIGHT(HEX(token_hash), 2) AS hash, used FROM refresh_tokens ORDER BY token_hash',
        );
        return rows.map(({ hash, used }) => ({ hash, used }));
      };
      assert.deepEqual(await remaining(), [
        { hash: '20', used: 1 },
        { hash: '30', used: 1 },
        { hash: '40', used: 0 },
      ]);
      assert.deepEqual(await cleanupOne(), { deleted: 1, batches: 1, limitReached: true });
      assert.deepEqual(await cleanupOne(), { deleted: 0, batches: 1, limitReached: false });
      assert.deepEqual(await remaining(), [
        { hash: '30', used: 1 },
        { hash: '40', used: 0 },
      ]);
    } finally {
      await connection.end();
    }
  },
);
