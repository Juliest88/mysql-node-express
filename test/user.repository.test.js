import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createUserRepository } from '../src/repositories/user.repository.js';

const USER_ROW = { id: 1, username: 'alice' };

const NEW_USER_INPUT = Object.freeze({
  username: 'bob',
  password: 'hash',
  first_name: 'Bob',
  last_name: 'Smith',
  email: 'bob@example.com',
});

test('lookup statements bind values and expose credentials only for email lookup', async () => {
  const calls = [];
  const repository = createUserRepository(async (sql, params) => {
    calls.push({ sql, params });
    return params[0] === 'missing' ? [] : [USER_ROW];
  });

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
  const repository = createUserRepository(async (sql, params) => {
    assert.match(sql, /INSERT INTO user/);
    assert.deepEqual(params, ['bob', 'hash', 'Bob', 'Smith', 'bob@example.com', 0, 'SuperUser']);
    return { insertId: 42 };
  });

  assert.equal(await repository.create(NEW_USER_INPUT), 42);
});

test('update filters undefined values and reports whether a row changed', async () => {
  const calls = [];
  const repository = createUserRepository(async (sql, params) => {
    calls.push({ sql, params });
    return { affectedRows: params.at(-1) === 1 ? 1 : 0 };
  });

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
  const repository = createUserRepository(() => assert.fail('Unexpected SQL'));

  for (const updates of [null, {}, { age: undefined }, { id: 5 }]) {
    await assert.rejects(repository.update(1, updates), /Invalid or empty update fields/);
  }
  await assert.rejects(repository.update(1, { role: 'InvalidRole' }), /Invalid user role/);
});

test('delete binds the ID and reports whether a row changed', async () => {
  const repository = createUserRepository(async (sql, [id]) => {
    assert.equal(sql, 'DELETE FROM user WHERE id = ?');
    return { affectedRows: id === 1 ? 1 : 0 };
  });

  assert.equal(await repository.delete(1), true);
  assert.equal(await repository.delete(999), false);
});
