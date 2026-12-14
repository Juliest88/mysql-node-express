import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { ResultSetHeader } from 'mysql2/promise';

import {
  runCleanupCli,
  runRefreshTokenCleanup,
} from '../scripts/database/cleanup-refresh-tokens.ts';
import { loadDatabaseConfig } from '../src/config/index.ts';

function fixture(...affectedRowCounts: number[]) {
  const calls: unknown[][] = [];
  let closed = 0;
  const openDatabase: Parameters<typeof runRefreshTokenCleanup>[1] = () => ({
    async query(statement) {
      calls.push([statement.text, [...statement.values]]);
      const affectedRows = affectedRowCounts.shift();
      assert.notEqual(affectedRows, undefined, 'Unexpected extra batch');
      return { affectedRows } as ResultSetHeader;
    },
    async close() {
      closed += 1;
    },
  });

  return { calls, openDatabase, countClosed: () => closed };
}

test('purges only expired rows oldest first and stops after the first partial batch', async () => {
  const { calls, openDatabase, countClosed } = fixture(1_000, 3);
  assert.deepEqual(await runRefreshTokenCleanup([], openDatabase), {
    deleted: 1_003,
    batches: 2,
    limitReached: false,
  });
  assert.equal(calls.length, 2);
  for (const [sql, params] of calls) {
    assert.match(
      String(sql).replace(/\s+/g, ' ').trim(),
      /^DELETE FROM refresh_tokens WHERE expires_at <= UTC_TIMESTAMP\(6\) ORDER BY expires_at, token_hash LIMIT \?$/,
    );
    assert.deepEqual(params, ['1000']);
  }
  assert.equal(countClosed(), 1);
});

test('caps full batches and closes even when the batch budget is exhausted', async () => {
  const { calls, openDatabase, countClosed } = fixture(2, 2);
  assert.deepEqual(
    await runRefreshTokenCleanup(['--batch-size', '2', '--max-batches', '2'], openDatabase),
    { deleted: 4, batches: 2, limitReached: true },
  );
  assert.deepEqual(
    calls.map(([, params]) => params),
    [['2'], ['2']],
  );
  assert.equal(countClosed(), 1);
});

test('rejects invalid CLI values before opening a pool', async () => {
  for (const args of [
    ['--batch-size', '1001'],
    ['--batch-size', '1.5'],
    ['--max-batches', '0'],
    ['--max-batches', '101'],
    ['--unknown'],
  ]) {
    await assert.rejects(runRefreshTokenCleanup(args, (): never => assert.fail('Unexpected pool')));
  }
});

test('does not retry query failures and always closes the pool', async () => {
  const failure = new Error('database unavailable');
  let attempts = 0;
  let closed = 0;
  await assert.rejects(
    runRefreshTokenCleanup([], () => ({
      async query() {
        attempts += 1;
        throw failure;
      },
      async close() {
        closed += 1;
      },
    })),
    (error) => error === failure,
  );
  assert.equal(attempts, 1);
  assert.equal(closed, 1);
});

test('loads strict production database settings without JWT, Redis or HTTP config', () => {
  const env = {
    NODE_ENV: 'production',
    DB_HOST: 'database.example.test',
    DB_USER: 'cleanup',
    DB_PASSWORD: 'database-password',
    DB_DATABASE: 'application',
    DB_OPERATION_TIMEOUT_MS: '1200',
    PORT: 'irrelevant',
  };
  assert.throws(() => loadDatabaseConfig(env), /DB_TLS_CA is required/);

  const config = loadDatabaseConfig(
    { ...env, DB_TLS_CA: '/config/test.pem' },
    {
      readFile(path, encoding) {
        assert.equal(path, '/config/test.pem');
        assert.equal(encoding, 'utf8');
        return 'test certificate';
      },
    },
  );
  assert.equal(config.db.ssl?.rejectUnauthorized, true);
  assert.equal(config.db.ssl?.verifyIdentity, true);
  assert.equal(config.dbOperationTimeoutMs, 1_200);
});

test('CLI uses database-only config and exits nonzero without production TLS', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../scripts/database/cleanup-refresh-tokens.ts', import.meta.url))],
    { env: { NODE_ENV: 'production' }, encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DB_TLS_CA is required in production/);
  assert.equal(result.stdout, '');
});

test('invalid delete counts stop cleanup immediately and fail the CLI safely', async () => {
  for (const result of [
    {},
    ...[-1, 0.5, 1001, 'private'].map((affectedRows) => ({ affectedRows })),
  ]) {
    let queries = 0;
    let closes = 0;
    const output: string[] = [];
    const status = await runCleanupCli(
      [],
      () => ({
        async query() {
          queries++;
          return result as ResultSetHeader;
        },
        async close() {
          closes++;
        },
      }),
      { log: (line) => output.push(line), error: (line) => output.push(line) },
    );
    assert.equal(status, 1);
    assert.deepEqual(output, ['Refresh token cleanup failed: Operation failed']);
    assert.equal(queries, 1);
    assert.equal(closes, 1);
  }
});

test('zero deletes reports completion', async () => {
  const { openDatabase, countClosed, calls } = fixture(0);
  const output: string[] = [];
  assert.equal(
    await runCleanupCli([], openDatabase, { log: (line) => output.push(line), error: assert.fail }),
    0,
  );
  assert.deepEqual(output, [
    JSON.stringify({ job: 'refresh-token-cleanup', deleted: 0, batches: 1, limitReached: false }),
  ]);
  assert.equal(countClosed(), 1);
  assert.equal(calls.length, 1);
});
