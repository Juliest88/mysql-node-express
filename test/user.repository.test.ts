import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { USER_ROLE } from '../src/modules/users/constants/user-role.constants.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';

type RepoDeps = Parameters<typeof createUserRepository>[0];
type UserRepoQueryFn = RepoDeps['query'];
type QueryResult = Awaited<ReturnType<UserRepoQueryFn>>;
type UserCreateInput = Parameters<ReturnType<typeof createUserRepository>['create']>[0];
type UserUpdateInput = Parameters<ReturnType<typeof createUserRepository>['update']>[1];

interface QueryCall {
  sql: string;
  params?: unknown[];
}

type QueryHandler = (sql: string, params?: unknown[]) => Promise<unknown> | unknown;

interface HarnessOptions {
  query?: QueryHandler;
  txQuery?: QueryHandler;
}

function createHarness(options: HarnessOptions = {}) {
  const calls: QueryCall[] = [];
  const txCalls: QueryCall[] = [];

  const defaultHandler: QueryHandler = () => {
    assert.fail('Unexpected SQL query');
  };

  const baseHandler = options.query ?? defaultHandler;
  const txHandler = options.txQuery ?? baseHandler;

  const query: UserRepoQueryFn = async ({ text: sql, values }) => {
    const params = [...values];
    calls.push({ sql, params });
    return (await baseHandler(sql, params)) as QueryResult;
  };

  const txQuery: UserRepoQueryFn = async ({ text: sql, values }) => {
    const params = [...values];
    txCalls.push({ sql, params });
    return (await txHandler(sql, params)) as QueryResult;
  };

  const repository = createUserRepository({
    query,
    withTransaction: (work) => work({ query: txQuery }),
  });

  return { repository, calls, txCalls };
}

const USER_ROW = {
  id: 1,
  username: 'alice',
  first_name: 'Alice',
  last_name: 'Smith',
  email: 'alice@example.com',
  role: USER_ROLE.MEMBER,
  age: 25,
};
const AUTH_ROW = { ...USER_ROW, auth_version: 1 };
const CREDENTIAL_ROW = { ...AUTH_ROW, password: 'hash' };

const NEW_USER_INPUT: UserCreateInput = Object.freeze({
  username: 'bob',
  password: 'hash',
  first_name: 'Bob',
  last_name: 'Smith',
  email: 'bob@example.com',
});

describe('userRepository', () => {
  describe('lookups', () => {
    test('binds values and exposes credentials only to credential readers', async () => {
      const { repository, calls } = createHarness({
        query: (sql, params) => {
          if (params?.[0] === 'missing') return [];
          if (sql.includes(', password, auth_version')) return [CREDENTIAL_ROW];
          if (sql.includes(', auth_version')) return [AUTH_ROW];
          return [USER_ROW];
        },
      });

      assert.deepEqual(await repository.findById(1), USER_ROW);
      assert.deepEqual(await repository.findAuthUser(1), AUTH_ROW);
      assert.deepEqual(await repository.findByUsername('alice'), USER_ROW);
      assert.deepEqual(await repository.findCredentials('alice@example.com'), CREDENTIAL_ROW);
      assert.equal(await repository.findByUsername('missing'), null);

      const [byId, authById, byUsername, byEmail] = calls;
      assert.ok(byId && authById && byUsername && byEmail);

      assert.match(byId.sql, /WHERE id = \? LIMIT 1$/);
      assert.doesNotMatch(byId.sql, /password|auth_version|SELECT \*/i);

      assert.match(authById.sql, /, auth_version FROM user WHERE id = \? LIMIT 1$/);
      assert.doesNotMatch(authById.sql, /password|SELECT \*/i);

      assert.match(byUsername.sql, /WHERE username = \? LIMIT 1$/);
      assert.match(byEmail.sql, /, password, auth_version FROM user WHERE email = \? LIMIT 1$/);

      assert.deepEqual(
        calls.map(({ params }) => params),
        [[1], [1], ['alice'], ['alice@example.com'], ['missing']],
      );
    });

    test('preserves MySQL timestamps as Date objects or strings', async () => {
      const date = new Date('2026-01-01T00:00:00.000Z');
      const timestampRows = [
        { ...USER_ROW, created_at: date, updated_at: date },
        { ...USER_ROW, created_at: '2026-01-01 00:00:00', updated_at: '2026-01-02 00:00:00' },
      ];

      for (const row of timestampRows) {
        const { repository } = createHarness({ query: () => [row] });
        assert.deepEqual(await repository.findById(row.id), row);
      }
    });
  });

  describe('creation', () => {
    test('defaults age to zero and binds every field', async () => {
      const { repository, calls } = createHarness({
        query: () => ({ insertId: 42 }),
      });

      assert.equal(await repository.create(NEW_USER_INPUT), 42);

      assert.equal(calls.length, 1);
      assert.match(calls[0]!.sql, /INSERT INTO user/);
      assert.deepEqual(calls[0]!.params, [
        'bob',
        'hash',
        'Bob',
        'Smith',
        'bob@example.com',
        0,
        USER_ROLE.MEMBER,
      ]);
    });
  });

  describe('updates and password rotation', () => {
    test('filters undefined values, bumps auth_version on sensitive updates, and reports changes', async () => {
      const { repository, calls } = createHarness({
        query: (_sql, params) => ({ affectedRows: params?.at(-1) === 1 ? 1 : 0 }),
      });

      assert.equal(await repository.update(1, { first_name: 'Ana', age: undefined }), true);
      assert.equal(await repository.update(999, { role: 'Admin' }), false);
      assert.equal(
        await repository.update(1, { password: 'hash', email: 'next@example.com' }),
        true,
      );
      assert.equal(await repository.update(1, { email: 'next@example.com' }), true);

      assert.deepEqual(calls, [
        { sql: 'UPDATE user SET first_name = ? WHERE id = ?', params: ['Ana', 1] },
        {
          sql: 'UPDATE user SET role = ?, auth_version = auth_version + 1 WHERE id = ?',
          params: ['Admin', 999],
        },
        {
          sql: 'UPDATE user SET password = ?, email = ?, auth_version = auth_version + 1 WHERE id = ?',
          params: ['hash', 'next@example.com', 1],
        },
        {
          sql: 'UPDATE user SET email = ?, auth_version = auth_version + 1 WHERE id = ?',
          params: ['next@example.com', 1],
        },
      ]);
    });

    test('rejects invalid update payloads without executing SQL', async () => {
      const { repository } = createHarness();
      const invalidPayloads: unknown[] = [null, {}, { age: undefined }, { id: 5 }];

      for (const updates of invalidPayloads) {
        await assert.rejects(
          repository.update(1, updates as UserUpdateInput),
          /Invalid or empty update fields/,
        );
      }

      await assert.rejects(
        repository.update(1, { role: 'InvalidRole' } as unknown as UserUpdateInput),
        /Invalid user role/,
      );
    });

    test('binds atomic password changes guarded by the verified version', async () => {
      const credential = { password: 'old-hash', auth_version: 7 };
      const { repository, calls, txCalls } = createHarness({
        query: (sql, params) => {
          if (sql.startsWith('SELECT')) return [credential];
          return { affectedRows: params?.[2] === 7 ? 1 : 0 };
        },
      });

      assert.deepEqual(await repository.findPasswordById(2), credential);
      assert.equal(await repository.replacePassword(2, 7, 'new-hash'), true);
      assert.equal(await repository.replacePassword(2, 6, 'different-hash'), false);

      assert.deepEqual(calls, [
        { sql: 'SELECT password, auth_version FROM user WHERE id = ? LIMIT 1', params: [2] },
      ]);
      assert.deepEqual(txCalls, [
        {
          sql: 'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
          params: ['new-hash', 2, 7],
        },
        {
          sql: 'INSERT INTO audit_events (actor_id, target_id, event_type, changed_fields, request_id)\n    VALUES (?, ?, ?, ?, ?)',
          params: [2, 2, 'user.password.changed', '["password"]', null],
        },
        {
          sql: 'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
          params: ['different-hash', 2, 6],
        },
      ]);
    });
  });

  describe('atomic administrator authorization', () => {
    test('rejects a revoked administrator before writing within the transaction', async () => {
      const { repository, calls, txCalls } = createHarness({
        txQuery: (sql) => {
          if (sql.includes('AS is_target')) return [{ is_target: 0 }];
          assert.match(sql, /SELECT role FROM user WHERE id = \? FOR UPDATE/);
          return [{ role: USER_ROLE.MEMBER }];
        },
      });
      await assert.rejects(repository.update(2, { age: 40 }, 1), { code: 'ADMIN_REQUIRED' });
      await assert.rejects(repository.delete(2, 1), { code: 'ADMIN_REQUIRED' });
      assert.equal(calls.length, 0);
      assert.equal(txCalls.length, 4);
    });

    test('permits an authorized actor and checks the last administrator only for removal', async () => {
      const { repository, calls } = createHarness({
        txQuery: (sql) => {
          if (sql.includes('AS is_target')) return [{ is_target: 1 }];
          if (sql.startsWith('SELECT role')) return [{ role: USER_ROLE.ADMIN }];
          return { affectedRows: 1 };
        },
      });
      assert.equal(await repository.update(2, { age: 40 }, 1), true);
      await assert.rejects(repository.delete(2, 1), { code: 'LAST_ADMIN' });
      assert.equal(calls.length, 0);
    });

    test('rejects a deleted actor and malformed role rows', async () => {
      for (const rows of [[], [{ role: 'unexpected' }]]) {
        const { repository } = createHarness({
          txQuery: (sql) => (sql.includes('AS is_target') ? [] : rows),
        });
        await assert.rejects(repository.update(2, { age: 40 }, 1));
      }
    });
  });

  describe('deletion and sole-admin protection', () => {
    test('binds the ID and reports whether a row changed', async () => {
      const { repository, txCalls } = createHarness({
        txQuery: (sql, params) => {
          if (sql.endsWith('FOR UPDATE')) return [];
          assert.equal(sql, 'DELETE FROM user WHERE id = ?');
          return { affectedRows: params?.[0] === 1 ? 1 : 0 };
        },
      });

      assert.equal(await repository.delete(1), true);
      assert.equal(await repository.delete(999), false);
      assert.equal(txCalls.filter((c) => c.sql.startsWith('DELETE')).length, 2);
    });

    test('prevents deleting or demoting the sole administrator inside a transaction', async () => {
      const { repository, calls, txCalls } = createHarness({
        query: () => assert.fail('A guard or write escaped its transaction'),
        txQuery: (sql, params) => {
          assert.match(sql, /^SELECT id = \? AS is_target .* ORDER BY id LIMIT 2 FOR UPDATE$/);
          assert.deepEqual(params, [1, USER_ROLE.ADMIN]);
          return [{ is_target: 1 }];
        },
      });

      await assert.rejects(repository.delete(1), { code: 'LAST_ADMIN' });
      await assert.rejects(repository.update(1, { role: USER_ROLE.MEMBER }), {
        code: 'LAST_ADMIN',
      });
      assert.equal(calls.length, 0);
      assert.equal(txCalls.length, 2);
    });

    test('allows deleting a member while the sole administrator remains', async () => {
      const { repository, calls, txCalls } = createHarness({
        query: () => assert.fail('A guard or write escaped its transaction'),
        txQuery: (sql, params) => {
          if (sql.endsWith('FOR UPDATE')) {
            assert.deepEqual(params, [2, USER_ROLE.ADMIN]);
            return [{ is_target: 0 }];
          }
          assert.deepEqual(params, [2]);
          return { affectedRows: 1 };
        },
      });

      assert.equal(await repository.delete(2), true);
      assert.equal(calls.length, 0);
      assert.deepEqual(
        txCalls.map((c) => c.sql),
        [txCalls[0]!.sql, 'DELETE FROM user WHERE id = ?'],
      );
    });
  });

  describe('error translation', () => {
    test('translates duplicate key errors at the repository boundary', async () => {
      const conflictCases = [
        ["Duplicate entry 'one' for key 'user.uq_user_email'", 'Email is already registered'],
        ["Duplicate entry 'two' for key 'uq_user_username'", 'Username is already taken'],
        ["Duplicate entry 'uq_user_email' for key 'other'", 'Resource already exists'],
        ['', 'Resource already exists'],
      ] as const;

      for (const [driverMessage, expectedMessage] of conflictCases) {
        const original = new InfrastructureError('DATABASE_CONFLICT', 'Resource already exists', {
          cause: driverMessage ? new Error(driverMessage) : undefined,
        });
        const { repository } = createHarness({
          query: () => {
            throw original;
          },
        });

        await assert.rejects(repository.create(NEW_USER_INPUT), {
          code: 'USER_CONFLICT',
          message: expectedMessage,
        });
        await assert.rejects(repository.update(1, { email: 'next@example.com' }), {
          code: 'USER_CONFLICT',
          message: expectedMessage,
        });
      }
    });

    test('rethrows unrelated errors unchanged', async () => {
      const unexpected = new Error('unrelated failure');
      const { repository } = createHarness({
        query: () => {
          throw unexpected;
        },
      });

      await assert.rejects(
        repository.create(NEW_USER_INPUT),
        (error: unknown) => error === unexpected,
      );
    });
  });
});

test('privileged mutations record only metadata in the same transaction, never on a miss', async () => {
  const { repository, calls, txCalls } = createHarness({
    query: () => assert.fail('Privileged mutation escaped transaction'),
    txQuery: (text, params) => {
      if (text.includes('AS is_target')) return [{ is_target: 0 }];
      if (text.startsWith('SELECT role')) return [{ role: USER_ROLE.ADMIN }];
      if (text.startsWith('INSERT INTO audit_events')) return { affectedRows: 1 };
      return { affectedRows: params?.includes(999) ? 0 : 1 };
    },
  });
  assert.equal(
    await repository.update(2, { password: 'fixture-hash', age: 40 }, 1, 'request-one'),
    true,
  );
  assert.equal(await repository.update(999, { age: 40 }, 1), false);
  assert.equal(await repository.delete(2, 1, 'request-two'), true);
  assert.equal(await repository.delete(999, 1), false);
  assert.equal(await repository.replacePassword(2, 7, 'fixture-hash', 'request-three'), true);
  const audits = txCalls.filter((call) => call.sql.startsWith('INSERT INTO audit_events'));
  assert.deepEqual(
    audits.map((call) => call.params),
    [
      [1, 2, 'admin.user.updated', '["password","age"]', 'request-one'],
      [1, 2, 'admin.user.deleted', '[]', 'request-two'],
      [2, 2, 'user.password.changed', '["password"]', 'request-three'],
    ],
  );
  assert.equal(calls.length, 0);
  assert.doesNotMatch(JSON.stringify(audits), /fixture-hash/);
});
