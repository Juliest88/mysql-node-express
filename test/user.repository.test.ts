import assert from 'node:assert/strict';
import { test } from 'node:test';

import { USER_ROLE } from '../src/modules/users/constants/user-role.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';

type UserRepoQueryFn = Parameters<typeof createUserRepository>[0]['query'];
type UserCreateInput = Parameters<ReturnType<typeof createUserRepository>['create']>[0];
type UserUpdateInput = Parameters<ReturnType<typeof createUserRepository>['update']>[1];

interface QueryCall {
  sql: string;
  params?: unknown[];
}

const USER_ROW = { id: 1, username: 'alice' };

const NEW_USER_INPUT: UserCreateInput = Object.freeze({
  username: 'bob',
  password: 'hash',
  first_name: 'Bob',
  last_name: 'Smith',
  email: 'bob@example.com',
});

test('lookup statements bind values and expose credentials only to credential readers', async () => {
  const calls: QueryCall[] = [];
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    return params?.[0] === 'missing' ? [] : [USER_ROW];
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });

  assert.deepEqual(await repository.findById(1), USER_ROW);
  assert.deepEqual(await repository.findAuthUser(1), USER_ROW);
  assert.deepEqual(await repository.findByUsername('alice'), USER_ROW);
  assert.deepEqual(await repository.findCredentials('alice@example.com'), USER_ROW);
  assert.equal(await repository.findByUsername('missing'), null);

  const [byId, authById, byUsername, byEmail] = calls;
  assert.ok(byId && authById && byUsername && byEmail);
  assert.match(byId.sql, /WHERE id = \? LIMIT 1$/);
  assert.match(authById.sql, /, auth_version FROM user WHERE id = \? LIMIT 1$/);
  assert.match(byUsername.sql, /WHERE username = \? LIMIT 1$/);
  assert.doesNotMatch(byId.sql, /password|auth_version|SELECT \*/i);
  assert.doesNotMatch(authById.sql, /password|SELECT \*/i);
  assert.match(byEmail.sql, /, password, auth_version FROM user WHERE email = \? LIMIT 1$/);
  assert.deepEqual(
    calls.map(({ params }) => params),
    [[1], [1], ['alice'], ['alice@example.com'], ['missing']],
  );
});

test('registration defaults age to zero and binds every field', async () => {
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    assert.match(sql, /INSERT INTO user/);
    assert.deepEqual(params, [
      'bob',
      'hash',
      'Bob',
      'Smith',
      'bob@example.com',
      0,
      USER_ROLE.MEMBER,
    ]);
    return { insertId: 42 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });

  assert.equal(await repository.create(NEW_USER_INPUT), 42);
});

test('update filters undefined values and reports whether a row changed', async () => {
  const calls: QueryCall[] = [];
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    return { affectedRows: params?.at(-1) === 1 ? 1 : 0 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });

  assert.equal(await repository.update(1, { first_name: 'Ana', age: undefined }), true);
  assert.equal(await repository.update(999, { role: 'Admin' }), false);
  assert.equal(await repository.update(1, { password: 'hash', email: 'next@example.com' }), true);
  assert.equal(await repository.update(1, { email: 'next@example.com' }), true);

  assert.deepEqual(calls, [
    { sql: 'UPDATE user SET first_name = ? WHERE id = ?', params: ['Ana', 1] },
    { sql: 'UPDATE user SET role = ? WHERE id = ?', params: ['Admin', 999] },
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

test('invalid updates never execute SQL', async () => {
  const query = (() => assert.fail('Unexpected SQL')) as unknown as UserRepoQueryFn;
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });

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

test('delete binds the ID and reports whether a row changed', async () => {
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    const [id] = params ?? [];
    if (sql.endsWith('FOR UPDATE')) return [];
    assert.equal(sql, 'DELETE FROM user WHERE id = ?');
    return { affectedRows: id === 1 ? 1 : 0 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });

  assert.equal(await repository.delete(1), true);
  assert.equal(await repository.delete(999), false);
});

test('sole administrator cannot be deleted or demoted', async () => {
  const query: UserRepoQueryFn = async (sql, parameters) => {
    assert.match(sql, /^SELECT id = \? AS is_target .* ORDER BY id LIMIT 2 FOR UPDATE$/);
    assert.deepEqual(parameters, [1, USER_ROLE.ADMIN]);
    return [{ is_target: 1 }];
  };
  const repository = createUserRepository({
    query: async () => assert.fail('A guard or write escaped its transaction'),
    withTransaction: (work) => work({ query }),
  });

  await assert.rejects(repository.delete(1), { code: 'LAST_ADMIN' });
  await assert.rejects(repository.update(1, { role: USER_ROLE.MEMBER }), { code: 'LAST_ADMIN' });
});

test('a member may be deleted while the only administrator remains', async () => {
  const calls: string[] = [];
  const query: UserRepoQueryFn = async (sql, parameters) => {
    calls.push(sql);
    if (sql.endsWith('FOR UPDATE')) {
      assert.deepEqual(parameters, [2, USER_ROLE.ADMIN]);
      return [{ is_target: 0 }];
    }
    assert.deepEqual(parameters, [2]);
    return { affectedRows: 1 };
  };
  const repository = createUserRepository({
    query: async () => assert.fail('A guard or write escaped its transaction'),
    withTransaction: (work) => work({ query }),
  });

  assert.equal(await repository.delete(2), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'DELETE FROM user WHERE id = ?');
});

test('user duplicate errors are translated at the repository boundary', async () => {
  const examples = [
    ["Duplicate entry 'one' for key 'user.uq_user_email'", 'Email is already registered'],
    ["Duplicate entry 'two' for key 'uq_user_username'", 'Username is already taken'],
    ["Duplicate entry 'uq_user_email' for key 'other'", 'Resource already exists'],
    ['', 'Resource already exists'],
  ] as const;
  for (const [driverMessage, message] of examples) {
    const original = new InfrastructureError('DATABASE_CONFLICT', 'Resource already exists', {
      cause: driverMessage ? new Error(driverMessage) : undefined,
    });
    const query: UserRepoQueryFn = async () => {
      throw original;
    };
    const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });
    await assert.rejects(repository.create(NEW_USER_INPUT), { code: 'USER_CONFLICT', message });
    await assert.rejects(repository.update(1, { email: 'next@example.com' }), {
      code: 'USER_CONFLICT',
      message,
    });
  }
  const unexpected = new Error('unrelated failure');
  const query: UserRepoQueryFn = async () => {
    throw unexpected;
  };
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });
  await assert.rejects(repository.create(NEW_USER_INPUT), (error) => error === unexpected);
});

test('password changes are bound atomic writes guarded by the verified version', async () => {
  const calls: QueryCall[] = [];
  const credential = { password: 'old-hash', auth_version: 7 };
  const query: UserRepoQueryFn = async (sql, params) => {
    calls.push({ sql, params });
    if (sql.startsWith('SELECT')) return [credential];
    return { affectedRows: params?.[2] === 7 ? 1 : 0 };
  };
  const repository = createUserRepository({ query, withTransaction: (work) => work({ query }) });
  assert.deepEqual(await repository.findPasswordById(2), credential);
  assert.equal(await repository.replacePassword(2, 7, 'new-hash'), true);
  assert.equal(await repository.replacePassword(2, 6, 'different-hash'), false);
  assert.deepEqual(calls, [
    { sql: 'SELECT password, auth_version FROM user WHERE id = ? LIMIT 1', params: [2] },
    {
      sql: 'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
      params: ['new-hash', 2, 7],
    },
    {
      sql: 'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
      params: ['different-hash', 2, 6],
    },
  ]);
});
