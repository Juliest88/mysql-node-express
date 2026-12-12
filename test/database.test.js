import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDatabase } from '../src/db/index.js';

function fixture(overrides = {}) {
  const calls = [];
  const connection = {
    ping: async () => calls.push('ping'),
    release: () => calls.push('release'),
    beginTransaction: async () => calls.push('begin'),
    commit: async () => calls.push('commit'),
    rollback: async () => calls.push('rollback'),
    execute: async () => [[{ id: 1 }]],
    ...overrides,
  };
  const pool = {
    getConnection: async () => connection,
    execute: connection.execute,
    end: async () => calls.push('end'),
  };
  return { db: createDatabase({}, { createPool: () => pool }), calls };
}

test('database readiness releases its connection even on failure', async () => {
  const { db, calls } = fixture({
    ping: async () => {
      throw new Error('offline');
    },
  });
  await assert.rejects(db.ready(), /offline/);
  assert.deepEqual(calls, ['release']);
  await db.close();
  assert.deepEqual(calls, ['release', 'end']);
});

test('database commits successful transactions', async () => {
  const { db, calls } = fixture();
  assert.deepEqual(await db.withTransaction(({ query }) => query('SELECT 1')), [{ id: 1 }]);
  assert.deepEqual(calls, ['begin', 'commit', 'release']);
});

test('database rolls back and releases the connection when a transaction cannot begin', async () => {
  const { db, calls } = fixture({
    beginTransaction: async () => {
      throw new Error('begin failed');
    },
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /begin failed/,
  );
  assert.deepEqual(calls, ['rollback', 'release']);
});

test('database surfaces connection release failures after a transaction', async () => {
  const { db } = fixture({
    release: () => {
      throw new Error('release failed');
    },
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /release failed/,
  );
});

test('database rolls back and releases the connection when commit fails', async () => {
  let commits = 0;
  const { db, calls } = fixture({
    commit: async () => {
      commits += 1;
      throw new Error('commit failed');
    },
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /commit failed/,
  );
  assert.equal(commits, 1);
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
});

test('database preserves original failure even if rollback fails', async () => {
  const { db, calls } = fixture({
    rollback: async () => {
      throw new Error('rollback failed');
    },
  });
  await assert.rejects(
    db.withTransaction(async () => {
      throw new Error('original');
    }),
    /original/,
  );
  assert.deepEqual(calls, ['begin', 'release']);
});

test('duplicate SQL errors map to safe HTTP conflict', async () => {
  const { db } = fixture({
    execute: async () => {
      throw Object.assign(new Error('uq_user_email private data'), { code: 'ER_DUP_ENTRY' });
    },
  });
  await assert.rejects(db.query('INSERT'), { status: 409, message: 'Email is already registered' });
});

test('database readiness and query succeed with explicit bound parameters', async () => {
  const { db, calls } = fixture({
    execute: async (sql, params) => {
      assert.equal(sql, 'SELECT ?');
      assert.deepEqual(params, [7]);
      return [[{ id: 7 }]];
    },
  });
  await db.ready();
  assert.deepEqual(calls, ['ping', 'release']);
  assert.deepEqual(await db.query('SELECT ?', [7]), [{ id: 7 }]);
  assert.deepEqual(await db.withTransaction(({ query }) => query('SELECT ?', [7])), [{ id: 7 }]);
});

test('database maps known errors and preserves unknown failures', async () => {
  const cases = [
    ['ER_DUP_ENTRY', 'uq_user_username', 409, 'Username is already taken'],
    ['ER_DUP_ENTRY', 'other index', 409, 'Resource already exists'],
    ['ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', 'private', 422, 'Invalid field value'],
    ['ER_NO_REFERENCED_ROW_2', 'private', 422, 'Referenced resource does not exist'],
  ];
  for (const [code, message, status, expected] of cases) {
    const error = Object.assign(new Error(message), { code });
    const { db } = fixture({
      execute: async () => {
        throw error;
      },
    });
    await assert.rejects(db.query('INSERT'), { status, message: expected });
  }
  const error = new Error('unknown database failure');
  const { db, calls } = fixture({
    execute: async () => {
      throw error;
    },
  });
  await assert.rejects(db.query('SELECT'), (actual) => actual === error);
  await assert.rejects(
    db.withTransaction(({ query }) => query('SELECT')),
    (actual) => actual === error,
  );
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
});

test('default pool can be created and closed without opening a connection', async () => {
  const db = createDatabase({ host: '127.0.0.1', user: 'fixture' });
  await db.close();
});
