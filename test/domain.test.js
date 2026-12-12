import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toPublicUser, toUserSession } from '../src/dtos/user.dto.js';
import { hasAnyRole, isUserRole, registrationRole } from '../src/models/user.model.js';
import { createUserRepository } from '../src/repositories/user.repository.js';
import { createUserService } from '../src/services/user.service.js';

const createUserServiceWithRow = (row) => {
  const findRow = async () => row;

  return createUserService({
    repository: {
      list: async () => [row],
      findById: findRow,
      findByUsername: findRow,
    },
  });
};

test('public DTO never leaks credentials or newly added private fields', () => {
  const row = {
    id: 1,
    username: 'alice',
    password: 'hash',
    reset_token: 'secret',
    future_field: 'private',
  };

  assert.deepEqual(toPublicUser(row), { id: 1, username: 'alice' });
  assert.deepEqual(toUserSession(row, 'jwt'), { id: 1, username: 'alice', token: 'jwt' });
  assert.equal(toPublicUser(null), null);
});

test('domain role policy is explicit and defaults to non-admin', () => {
  assert.equal(registrationRole(), 'SuperUser');
  assert.equal(isUserRole('Admin'), true);
  assert.equal(isUserRole('root'), false);
  assert.equal(hasAnyRole({ role: 'SuperUser' }, ['Admin']), false);
  assert.equal(hasAnyRole({ role: 'SuperUser' }, []), true);
});

test('repository rejects unrecognized roles before executing SQL', async () => {
  const repository = createUserRepository(() => assert.fail('Unexpected SQL'));

  await assert.rejects(repository.update(1, { role: 'root' }), /Invalid user role/);
});

test('service protects list and lookup output against unexpected columns', async () => {
  const service = createUserServiceWithRow({ id: 1, password: 'hash', internal: 'private' });

  assert.deepEqual(await service.list({}), [{ id: 1 }]);
  assert.deepEqual(await service.byId(1), { id: 1 });
  assert.deepEqual(await service.byUsername('alice'), { id: 1 });
});
