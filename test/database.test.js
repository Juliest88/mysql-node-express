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
