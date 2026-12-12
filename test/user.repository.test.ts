import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createUserRepository } from '../src/repositories/user.repository.ts';

type UserRepoQueryFn = Parameters<typeof createUserRepository>[0];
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

test('lookup statements bind values and expose credentials only for email lookup', async () => {
  const calls: QueryCall[] = [];
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    return params?.[0] === 'missing' ? [] : [USER_ROW];
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository(query);

  assert.deepEqual(await repository.findById(1), USER_ROW);
  assert.deepEqual(await repository.findAuthUser(1), USER_ROW);
  assert.deepEqual(await repository.findByUsername('alice'), USER_ROW);
  assert.deepEqual(await repository.findCredentials('alice@example.com'), USER_ROW);
  assert.equal(await repository.findByUsername('missing'), null);

  assert.match(calls[0].sql, /WHERE id = \? LIMIT 1$/);
  assert.match(calls[1].sql, /, auth_version FROM user WHERE id = \? LIMIT 1$/);
  assert.match(calls[2].sql, /WHERE username = \? LIMIT 1$/);
  assert.doesNotMatch(calls[0].sql, /password|auth_version|SELECT \*/i);
  assert.doesNotMatch(calls[1].sql, /password|SELECT \*/i);
  assert.match(calls[3].sql, /, password, auth_version FROM user WHERE email = \? LIMIT 1$/);
  assert.deepEqual(
    calls.map(({ params }) => params),
    [[1], [1], ['alice'], ['alice@example.com'], ['missing']],
  );
});

test('registration defaults age to zero and binds every field', async () => {
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    assert.match(sql, /INSERT INTO user/);
    assert.deepEqual(params, ['bob', 'hash', 'Bob', 'Smith', 'bob@example.com', 0, 'SuperUser']);
    return { insertId: 42 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository(query);

  assert.equal(await repository.create(NEW_USER_INPUT), 42);
});

test('update filters undefined values and reports whether a row changed', async () => {
  const calls: QueryCall[] = [];
  const query = (async (sql: string, params?: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    return { affectedRows: params?.at(-1) === 1 ? 1 : 0 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository(query);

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
  const repository = createUserRepository(query);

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
    assert.equal(sql, 'DELETE FROM user WHERE id = ?');
    return { affectedRows: id === 1 ? 1 : 0 };
  }) as unknown as UserRepoQueryFn;
  const repository = createUserRepository(query);

  assert.equal(await repository.delete(1), true);
  assert.equal(await repository.delete(999), false);
});
