import assert from 'node:assert/strict';
import { test } from 'node:test';

import { toUserSession } from '../src/modules/auth/dtos/auth.dto.ts';
import { isUserRole } from '../src/modules/users/constants/user-role.constants.ts';
import { toPublicUser } from '../src/modules/users/dtos/user.dto.ts';
import { hasAnyRole, registrationRole } from '../src/modules/users/models/user.model.ts';
import type { PublicUser } from '../src/modules/users/models/user.types.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import type { UserRepository } from '../src/modules/users/services/user.ports.ts';
import { UserService } from '../src/modules/users/services/user.service.ts';
import type { UserPage } from '../src/modules/users/services/user.types.ts';

type UserRow = Record<string, unknown>;
type QueryExecutor = Parameters<typeof createUserRepository>[0]['query'];

const createUserServiceWithRow = (row: UserRow): UserService => {
  const findRow = async () => row as unknown as Awaited<ReturnType<UserRepository['findById']>>;
  const repository = {
    list: async () => [row] as unknown as Awaited<ReturnType<UserRepository['list']>>,
    findById: findRow,
    findByUsername: findRow,
  } as unknown as UserRepository;

  return new UserService({
    repository,
    passwords: {
      hash: async (value: string) => value,
      compare: async () => false,
    },
  });
};

test('public DTO never leaks credentials or newly added private fields', () => {
  const row: UserRow = {
    id: 1,
    username: 'alice',
    password: 'hash',
    reset_token: 'secret',
    future_field: 'private',
  };

  assert.deepEqual(toPublicUser(row as unknown as PublicUser), { id: 1, username: 'alice' });
  assert.deepEqual(toUserSession(row as unknown as PublicUser, 'jwt'), {
    id: 1,
    username: 'alice',
    token: 'jwt',
  });
  assert.equal(toPublicUser(null), null);
});

test('domain role policy is explicit and defaults to non-admin', () => {
  assert.equal(registrationRole(), 'Member');
  assert.equal(isUserRole('Admin'), true);
  assert.equal(isUserRole('root'), false);
  assert.equal(hasAnyRole({ role: 'Member' } as unknown as PublicUser, ['Admin']), false);
  assert.equal(hasAnyRole({ role: 'Member' } as unknown as PublicUser, []), true);
});

test('repository rejects unrecognized roles before executing SQL', async () => {
  const unexpectedQuery = ((): never => assert.fail('Unexpected SQL')) as unknown as QueryExecutor;
  const repository = createUserRepository({
    query: unexpectedQuery,
    withTransaction: (work) => work({ query: unexpectedQuery }),
  });

  await assert.rejects(
    repository.update(1, { role: 'root' } as unknown as Parameters<UserRepository['update']>[1]),
    /Invalid user role/,
  );
});

test('service protects list and lookup output against unexpected columns', async () => {
  const service = createUserServiceWithRow({ id: 1, password: 'hash', internal: 'private' });

  assert.deepEqual(await service.list({} as unknown as UserPage), [{ id: 1 }]);
  assert.deepEqual(await service.byId(1), { id: 1 });
  assert.deepEqual(await service.byUsername('alice'), { id: 1 });
});
