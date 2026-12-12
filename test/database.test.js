import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDatabase } from '../src/db/index.js';

const TIMEOUT_MS = 15;
const READINESS_SQL =
  'SELECT user.auth_version, refresh_tokens.token_hash FROM user CROSS JOIN refresh_tokens LIMIT 0';
const COMMAND_TIMEOUT_ERROR = { status: 503, code: 'DB_COMMAND_TIMEOUT' };
const ACQUIRE_TIMEOUT_ERROR = { status: 503, code: 'DB_ACQUIRE_TIMEOUT' };

const createSqlError = (code, message) => Object.assign(new Error(message), { code });

/** Returns an async function that always rejects with `error`. */
const failWith = (error) => async () => {
  throw error;
};

/** Matches only the exact error instance. */
const sameError = (expected) => (actual) => actual === expected;

/** Builds a database adapter backed by controllable connection and pool fakes. */
function createDbFixture(connectionOverrides = {}, { acquire, timeoutMs } = {}) {
  const calls = [];
  const connection = {
    destroy: () => calls.push('destroy'),
    release: () => calls.push('release'),
    beginTransaction: async () => calls.push('begin'),
    commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'),
    execute: async () => [[{ id: 1 }]],
    ...connectionOverrides,
  };
  const pool = {
    getConnection: acquire ?? (async () => connection),
    end: async () => calls.push('end'),
  };

  return {
    db: createDatabase({}, { createPool: () => pool, timeoutMs }),
    calls,
  };
}

// Lifecycle and readiness

test('default pool can be created and closed without opening a connection', async () => {
  const db = createDatabase({ host: '127.0.0.1', user: 'fixture' });
  await db.close();
});

test('database readiness releases its connection even on failure', async () => {
  const { db, calls } = createDbFixture({ execute: failWith(new Error('offline')) });

  await assert.rejects(db.ready(), /offline/);
  assert.deepEqual(calls, ['release']);

  await db.close();
  assert.deepEqual(calls, ['release', 'end']);
});

test('readiness refuses a missing user schema or credential migration', async () => {
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']) {
    const { db, calls } = createDbFixture({
      execute: async (sql) => {
        assert.equal(sql, READINESS_SQL);
        throw createSqlError(code, 'missing schema');
      },
    });

    await assert.rejects(db.ready(), { status: 503, code: 'DB_SCHEMA_NOT_READY' });
    assert.deepEqual(calls, ['release']);
  }
});

test('database readiness and query succeed with explicit bound parameters', async () => {
  const { db, calls } = createDbFixture({
    execute: async (sql, params) => {
      if (sql === READINESS_SQL) return [[]];
      assert.equal(sql, 'SELECT ?');
      assert.deepEqual(params, [7]);
      return [[{ id: 7 }]];
    },
  });

  await db.ready();
  assert.deepEqual(calls, ['release']);
  assert.deepEqual(await db.query('SELECT ?', [7]), [{ id: 7 }]);
  assert.deepEqual(await db.withTransaction(({ query }) => query('SELECT ?', [7])), [{ id: 7 }]);
});

// Transactions

test('database commits successful transactions', async () => {
  const { db, calls } = createDbFixture();

  assert.deepEqual(await db.withTransaction(({ query }) => query('SELECT 1')), [{ id: 1 }]);
  assert.deepEqual(calls, ['begin', 'commit', 'release']);
});

test('database rolls back and releases the connection when a transaction cannot begin', async () => {
  const { db, calls } = createDbFixture({
    beginTransaction: failWith(new Error('begin failed')),
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /begin failed/,
  );
  assert.deepEqual(calls, ['rollback', 'release']);
});

test('database rolls back and releases the connection when commit fails', async (t) => {
  const commit = t.mock.fn(failWith(new Error('commit failed')));
  const { db, calls } = createDbFixture({ commit });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /commit failed/,
  );
  assert.equal(commit.mock.callCount(), 1);
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
});

test('database preserves original failure even if rollback fails', async () => {
  const { db, calls } = createDbFixture({
    rollback: failWith(new Error('rollback failed')),
  });

  await assert.rejects(db.withTransaction(failWith(new Error('original'))), /original/);
  assert.deepEqual(calls, ['begin', 'destroy']);
});

test('database surfaces connection release failures after a transaction', async () => {
  const { db } = createDbFixture({
    release: () => {
      throw new Error('release failed');
    },
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /release failed/,
  );
});

// Error mapping

test('database maps known errors to safe HTTP errors', async () => {
  const cases = [
    ['ER_DUP_ENTRY', 'uq_user_email private data', 409, 'Email is already registered'],
    ['ER_DUP_ENTRY', 'uq_user_username', 409, 'Username is already taken'],
    ['ER_DUP_ENTRY', 'other index', 409, 'Resource already exists'],
    ['ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 'private', 422, 'Invalid field value'],
    ['ER_NO_REFERENCED_ROW_2', 'private', 422, 'Referenced resource does not exist'],
  ];

  for (const [code, message, status, expected] of cases) {
    const { db } = createDbFixture({ execute: failWith(createSqlError(code, message)) });
    await assert.rejects(db.query('INSERT'), { status, message: expected });
  }
});

test('database preserves unknown failures', async () => {
  const unknownError = new Error('unknown database failure');
  const { db, calls } = createDbFixture({ execute: failWith(unknownError) });

  await assert.rejects(db.query('SELECT'), sameError(unknownError));
  await assert.rejects(
    db.withTransaction(({ query }) => query('SELECT')),
    sameError(unknownError),
  );
  assert.deepEqual(calls, ['release', 'begin', 'rollback', 'release']);
});

// Deadlines

test('acquire errors before the deadline are preserved', async () => {
  const error = new Error('pool disconnected');
  const { db } = createDbFixture({}, { acquire: failWith(error) });

  await assert.rejects(db.query('SELECT 1'), sameError(error));
});

test('acquire deadline releases a connection that arrives after the deadline', async () => {
  const events = [];
  const pending = Promise.withResolvers();
  const { db } = createDbFixture({}, { timeoutMs: TIMEOUT_MS, acquire: () => pending.promise });

  await assert.rejects(db.query('SELECT 1'), ACQUIRE_TIMEOUT_ERROR);
  pending.resolve({ release: () => events.push('late release') });
  await pending.promise;
  assert.deepEqual(events, ['late release']);
});

test('a pool request that rejects after its deadline is handled', async () => {
  const pending = Promise.withResolvers();
  const { db } = createDbFixture({}, { timeoutMs: TIMEOUT_MS, acquire: () => pending.promise });

  await assert.rejects(db.query('SELECT 1'), ACQUIRE_TIMEOUT_ERROR);
  pending.reject(new Error('late pool failure'));
  await new Promise((resolve) => setImmediate(resolve));
});

test('a stalled MySQL command discards its connection and the next query can succeed', async () => {
  const stalled = Promise.withResolvers();
  let commands = 0;
  const { db, calls } = createDbFixture(
    {
      execute: () => (++commands === 1 ? stalled.promise : Promise.resolve([[{ id: 1 }]])),
    },
    { timeoutMs: TIMEOUT_MS },
  );

  await assert.rejects(db.query('SELECT 1'), COMMAND_TIMEOUT_ERROR);
  assert.deepEqual(calls, ['destroy']);

  assert.deepEqual(await db.query('SELECT 1'), [{ id: 1 }]);
  stalled.reject(new Error('closed'));
  assert.deepEqual(calls, ['destroy', 'release']);
});

test('a command timeout in a transaction prevents reuse and further commands', async () => {
  const stalled = Promise.withResolvers();
  const { db, calls } = createDbFixture(
    { execute: () => stalled.promise },
    { timeoutMs: TIMEOUT_MS },
  );

  await assert.rejects(
    db.withTransaction(({ query }) => query('SELECT 1')),
    COMMAND_TIMEOUT_ERROR,
  );
  assert.deepEqual(calls, ['begin', 'destroy']);
});
