import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDatabase } from '../src/shared/db/index.ts';
import { sql, type SqlStatement } from '../src/shared/db/sql.ts';
import { createDependencyMetrics } from '../src/shared/utils/dependency-metrics.utils.ts';

type DatabaseOptions = NonNullable<Parameters<typeof createDatabase>[1]>;
type PoolFactory = NonNullable<DatabaseOptions['createPool']>;
type FakePool = ReturnType<PoolFactory>;
type FakeConnection = Awaited<ReturnType<FakePool['getConnection']>>;

interface FixtureOptions {
  acquire?: FakePool['getConnection'];
  timeoutMs?: number;
  metrics?: DatabaseOptions['metrics'];
}

const TIMEOUT_MS = 15;
const READINESS_SQL = `SELECT user.id, user.username, user.password, user.first_name, user.last_name,
    user.email, user.role, user.age, user.created_at, user.updated_at, user.auth_version,
    refresh_tokens.token_hash, refresh_tokens.family_id, refresh_tokens.user_id,
    refresh_tokens.auth_version, refresh_tokens.expires_at, refresh_tokens.used,
    audit_events.id, audit_events.actor_id, audit_events.target_id, audit_events.event_type,
    audit_events.changed_fields, audit_events.request_id, audit_events.created_at
   FROM user CROSS JOIN refresh_tokens CROSS JOIN audit_events LIMIT 0`;
const COMMAND_TIMEOUT_ERROR = { code: 'DB_COMMAND_TIMEOUT' };
const ACQUIRE_TIMEOUT_ERROR = { code: 'DB_ACQUIRE_TIMEOUT' };

const createSqlError = (code: string, message: string): Error & { code: string } =>
  Object.assign(new Error(message), { code });

/** Returns an async function that always rejects with `error`. */
const failWith = (error: unknown) => async (): Promise<never> => {
  throw error;
};

/** Matches only the exact error instance. */
const sameError =
  (expected: unknown) =>
  (actual: unknown): boolean =>
    actual === expected;

/** Builds a database adapter backed by controllable connection and pool fakes. */
function createDbFixture(
  connectionOverrides: Partial<FakeConnection> = {},
  { acquire, timeoutMs, metrics }: FixtureOptions = {},
) {
  const calls: string[] = [];
  const connection = {
    destroy: (): number => calls.push('destroy'),
    release: (): number => calls.push('release'),
    beginTransaction: async (): Promise<number> => calls.push('begin'),
    commit: async (): Promise<number> => calls.push('commit'),
    rollback: async (): Promise<number> => calls.push('rollback'),
    execute: async (): Promise<unknown> => [[{ id: 1 }]],
    ...connectionOverrides,
  } as unknown as FakeConnection;

  const pool = {
    getConnection: acquire ?? (async (): Promise<FakeConnection> => connection),
    end: async (): Promise<number> => calls.push('end'),
  } as unknown as FakePool;

  return {
    db: createDatabase({}, { createPool: (): FakePool => pool, timeoutMs, metrics }),
    calls,
  };
}

// Lifecycle and readiness

test('default pool can be created and closed without opening a connection', async () => {
  const db = createDatabase({ host: '127.0.0.1', user: 'fixture' });
  await db.close();
});

test('database readiness releases its connection even on failure', async () => {
  const { db, calls } = createDbFixture({
    execute: failWith(new Error('offline')),
  });

  await assert.rejects(db.ready(), /offline/);
  assert.deepEqual(calls, ['release']);

  await db.close();
  assert.deepEqual(calls, ['release', 'end']);
});

test('readiness refuses a missing user schema or credential migration', async () => {
  for (const code of ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR']) {
    const { db, calls } = createDbFixture({
      execute: failWith(createSqlError(code, 'missing schema')),
    });

    await assert.rejects(db.ready(), { code: 'DB_SCHEMA_NOT_READY' });
    assert.deepEqual(calls, ['release']);
  }
});

test('database readiness rejects the legacy user role schema', async () => {
  const { db, calls } = createDbFixture({
    execute: (async () => [[], []]) as FakeConnection['execute'],
  });

  await assert.rejects(db.ready(), { code: 'DB_SCHEMA_NOT_READY' });
  assert.deepEqual(calls, ['release']);
});

test('database readiness and query succeed with explicit bound parameters', async () => {
  const { db, calls } = createDbFixture({
    execute: (async (sql: unknown, params?: unknown[]) => {
      if (sql === READINESS_SQL) return [[], []];
      if (typeof sql === 'string' && sql.includes('information_schema.COLUMNS')) {
        assert.match(sql, /BINARY COLUMN_TYPE = 'enum\(''Admin'',''Member''\)'/);
        return [[{ ready: 1 }], []];
      }
      assert.equal(sql, 'SELECT ?');
      assert.deepEqual(params, [7]);
      return [[{ id: 7 }], []];
    }) as unknown as FakeConnection['execute'],
  });

  await db.ready();
  assert.deepEqual(calls, ['release']);
  // @ts-expect-error plain SQL strings must not satisfy the database port
  await assert.rejects(db.query('SELECT 7'), /Untrusted SQL statement/);
  const forged = { text: 'SELECT 7', values: [] } as unknown as SqlStatement;
  await assert.rejects(
    db.withTransaction(({ query }) => query(forged)),
    /Untrusted SQL statement/,
  );
  assert.deepEqual(await db.query(sql`SELECT ${7}`), [{ id: 7 }]);
  assert.deepEqual(await db.withTransaction(({ query }) => query(sql`SELECT ${7}`)), [{ id: 7 }]);
});

// Transactions

test('database commits successful transactions', async () => {
  const { db, calls } = createDbFixture();

  assert.deepEqual(await db.withTransaction(({ query }) => query(sql`SELECT 1`)), [{ id: 1 }]);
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
  const { db, calls } = createDbFixture({
    commit,
  });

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
    release: ((): void => {
      throw new Error('release failed');
    }) as FakeConnection['release'],
  });

  await assert.rejects(
    db.withTransaction(async () => 'result'),
    /release failed/,
  );
});

// Error mapping

test('database maps driver failures to generic application codes', async () => {
  const cases: Array<[string, string, string, string]> = [
    ['ER_DUP_ENTRY', 'uq_user_email private data', 'DATABASE_CONFLICT', 'Resource already exists'],
    ['ER_DUP_ENTRY', 'uq_user_username', 'DATABASE_CONFLICT', 'Resource already exists'],
    ['ECONNREFUSED', 'private', 'DB_UNAVAILABLE', 'Database unavailable'],
    ['PROTOCOL_CONNECTION_LOST', 'private', 'DB_UNAVAILABLE', 'Database unavailable'],
    ['ER_LOCK_DEADLOCK', 'private lock details', 'DB_DEADLOCK', 'Database deadlock'],
    ['ER_DUP_ENTRY', 'other index', 'DATABASE_CONFLICT', 'Resource already exists'],
    [
      'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD',
      'private',
      'DATABASE_INVALID_VALUE',
      'Invalid field value',
    ],
    [
      'ER_NO_REFERENCED_ROW_2',
      'private',
      'DATABASE_MISSING_REFERENCE',
      'Referenced resource does not exist',
    ],
  ];

  for (const [code, message, domainCode, expected] of cases) {
    const { db } = createDbFixture({
      execute: failWith(createSqlError(code, message)),
    });
    await assert.rejects(db.query(sql`INSERT`), { code: domainCode, message: expected });
  }
});

test('database preserves unknown errors with inherited codes', async () => {
  for (const code of ['constructor', 'toString', '__proto__']) {
    const error = createSqlError(code, 'unexpected driver error');
    const { db } = createDbFixture({ execute: failWith(error) });
    await assert.rejects(db.query(sql`SELECT 1`), sameError(error));
  }
});

test('database preserves unknown failures', async () => {
  const unknownError = new Error('unknown database failure');
  const { db, calls } = createDbFixture({
    execute: failWith(unknownError),
  });

  await assert.rejects(db.query(sql`SELECT`), sameError(unknownError));
  await assert.rejects(
    db.withTransaction(({ query }) => query(sql`SELECT`)),
    sameError(unknownError),
  );
  assert.deepEqual(calls, ['release', 'begin', 'rollback', 'release']);
});

// Deadlines

test('acquire errors before the deadline are preserved', async () => {
  const error = new Error('pool disconnected');
  const { db } = createDbFixture({}, { acquire: failWith(error) });

  await assert.rejects(db.query(sql`SELECT 1`), sameError(error));
});

test('acquire deadline releases a connection that arrives after the deadline', async () => {
  const metrics = createDependencyMetrics();
  const events: string[] = [];
  const pending = Promise.withResolvers<FakeConnection>();
  const { db } = createDbFixture(
    {},
    { timeoutMs: TIMEOUT_MS, acquire: () => pending.promise, metrics },
  );

  await assert.rejects(db.query(sql`SELECT 1`), ACQUIRE_TIMEOUT_ERROR);
  assert.match(metrics.render(), /^mysql_acquisition_timeouts_total 1$/m);
  assert.match(metrics.render(), /^mysql_late_connection_releases_total 0$/m);
  assert.ok(
    metrics.render().includes('dependency_operation_failures_total{operation="mysql_acquire"} 1'),
  );
  pending.resolve({
    release: (): number => events.push('late release'),
  } as unknown as FakeConnection);
  await pending.promise;
  assert.deepEqual(events, ['late release']);
  assert.match(metrics.render(), /^mysql_late_connection_releases_total 1$/m);
});

test('a pool request that rejects after its deadline is handled', async () => {
  const pending = Promise.withResolvers<FakeConnection>();
  const { db } = createDbFixture({}, { timeoutMs: TIMEOUT_MS, acquire: () => pending.promise });

  await assert.rejects(db.query(sql`SELECT 1`), ACQUIRE_TIMEOUT_ERROR);
  pending.reject(new Error('late pool failure'));
  await new Promise((resolve) => setImmediate(resolve));
});

test('a stalled MySQL command discards its connection and the next query can succeed', async () => {
  const stalled = Promise.withResolvers<unknown>();
  let commands = 0;
  const { db, calls } = createDbFixture(
    {
      execute: ((): Promise<unknown> =>
        ++commands === 1
          ? stalled.promise
          : Promise.resolve([[{ id: 1 }]])) as FakeConnection['execute'],
    },
    { timeoutMs: TIMEOUT_MS },
  );

  await assert.rejects(db.query(sql`SELECT 1`), COMMAND_TIMEOUT_ERROR);
  assert.deepEqual(calls, ['destroy']);

  assert.deepEqual(await db.query(sql`SELECT 1`), [{ id: 1 }]);
  stalled.reject(new Error('closed'));
  assert.deepEqual(calls, ['destroy', 'release']);
});

test('a command timeout in a transaction prevents reuse and further commands', async () => {
  const stalled = Promise.withResolvers<unknown>();
  const { db, calls } = createDbFixture(
    { execute: ((): Promise<unknown> => stalled.promise) as FakeConnection['execute'] },
    { timeoutMs: TIMEOUT_MS },
  );

  await assert.rejects(
    db.withTransaction(({ query }) => query(sql`SELECT 1`)),
    COMMAND_TIMEOUT_ERROR,
  );
  assert.deepEqual(calls, ['begin', 'destroy']);
});

test('a transaction-wide deadline discards the connection even between commands', async () => {
  const stalled = Promise.withResolvers<void>();
  const { db, calls } = createDbFixture({}, { timeoutMs: TIMEOUT_MS });
  const transaction = db.withTransaction(async ({ query }) => {
    await stalled.promise;
    return query(sql`SELECT 1`);
  });
  await assert.rejects(transaction, COMMAND_TIMEOUT_ERROR);
  assert.deepEqual(calls, ['begin', 'destroy']);
  stalled.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ['begin', 'destroy']);
});

test('a deadlocked transaction rolls back without replaying its callback', async (t) => {
  const cause = createSqlError('ER_LOCK_DEADLOCK', 'private lock details');
  const { db, calls } = createDbFixture({
    execute: failWith(cause),
  });
  const run = t.mock.fn(({ query }: { query: typeof db.query }) =>
    query(sql`UPDATE user SET age = 30`),
  );

  await assert.rejects(db.withTransaction(run), {
    code: 'DB_DEADLOCK',
    cause,
  });
  assert.equal(run.mock.callCount(), 1);
  assert.deepEqual(calls, ['begin', 'rollback', 'release']);
});

test('only pool acquisition maps mysql2 queue exhaustion and later calls recover', async () => {
  const error = new Error('Queue limit reached.');
  let attempts = 0;
  let releases = 0;
  const { db } = createDbFixture(
    {},
    {
      acquire: async () => {
        if (++attempts === 1) throw error;
        return {
          execute: async () => [[]],
          release: () => releases++,
        } as unknown as FakeConnection;
      },
    },
  );
  await assert.rejects(db.query(sql`SELECT 1`), { code: 'DB_UNAVAILABLE', cause: error });
  assert.deepEqual(await db.query(sql`SELECT 1`), []);
  assert.equal(attempts, 2);
  assert.equal(releases, 1);
  const command = createDbFixture({ execute: failWith(error) });
  await assert.rejects(command.db.query(sql`SELECT 1`), sameError(error));
});

test('readiness requires exactly one numeric role marker and releases on invalid results', async () => {
  for (const rows of [
    undefined,
    {},
    [null],
    [{}],
    [{ ready: '1' }],
    [{ ready: 0 }],
    [{ ready: 1 }, { ready: 1 }],
  ]) {
    const { db, calls } = createDbFixture({
      execute: (async () => [rows, []]) as unknown as FakeConnection['execute'],
    });
    await assert.rejects(db.ready(), { code: 'DB_SCHEMA_NOT_READY' });
    assert.deepEqual(calls, ['release']);
  }
});

test('successful MySQL acquisition is observed without exposing query parameters', async () => {
  const metrics = createDependencyMetrics();
  const { db } = createDbFixture({}, { metrics });
  await db.query(sql`SELECT ${'private-fixture'}`);
  assert.ok(
    metrics
      .render()
      .includes('dependency_operation_duration_seconds_count{operation="mysql_acquire"} 1'),
  );
  assert.ok(
    metrics.render().includes('dependency_operation_failures_total{operation="mysql_acquire"} 0'),
  );
  assert.doesNotMatch(metrics.render(), /private-fixture/);
});
