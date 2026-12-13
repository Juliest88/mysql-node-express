import type { Express } from 'express';
import type request from 'supertest';

import type { AppPasswordHasher, AppTokenService, AppUserRepository } from '../../src/app.types.ts';
import type { PublicUser } from '../../src/modules/users/models/user.types.ts';
import { createApp, type CreateAppOptions } from './create-app.ts';

export const USERS_BASE = '/api/v1/users';
export const ADMIN_USER: PublicUser = {
  id: 1,
  username: 'admin',
  first_name: 'Admin',
  last_name: 'User',
  email: 'admin@example.com',
  role: 'Admin',
  age: 35,
};
export const MEMBER_USER: PublicUser = {
  id: 2,
  username: 'member',
  first_name: 'Member',
  last_name: 'User',
  email: 'member@example.com',
  role: 'Member',
  age: 28,
};

export const VALID_REGISTRATION = {
  username: 'alice',
  first_name: 'Alice',
  last_name: 'Smith',
  email: 'alice@example.com',
  password: 'fixture-password123',
  confirm_password: 'fixture-password123',
  age: 30,
} as const;

export const withBearer = (req: request.Test, token = 'admin'): request.Test =>
  req.set('Authorization', `Bearer ${token}`);

export function createTestApp(
  repositoryOverrides: Partial<AppUserRepository> = {},
  appOptions: Partial<CreateAppOptions> = {},
): Express {
  const repository: AppUserRepository = {
    findById: async (id) =>
      [ADMIN_USER, MEMBER_USER].find((user) => user.id === Number(id)) ?? null,
    findAuthUser: async (id) => {
      const user = await repository.findById(id);
      return user ? { auth_version: 1, ...user } : null;
    },
    findByUsername: async (name) =>
      [ADMIN_USER, MEMBER_USER].find((user) => user.username === name) ?? null,
    list: async () => [ADMIN_USER, MEMBER_USER],
    findCredentials: async () => ({
      ...MEMBER_USER,
      password: 'hash:fixture-password123',
      auth_version: 1,
    }),
    findPasswordById: async () => ({ password: 'hash:fixture-password123', auth_version: 1 }),
    replacePassword: async () => true,
    create: async () => 2,
    update: async () => true,
    delete: async () => true,
    ...repositoryOverrides,
  };

  const passwords: AppPasswordHasher = {
    hash: async (value) => `hash:${value}`,
    compare: async (value, hash) => hash === `hash:${value}`,
  };

  const tokens: AppTokenService = {
    sign: () => 'member',
    verify: (token) => {
      if (token === 'admin') return { sub: '1', av: 1 };
      if (token === 'member') return { sub: '2', av: 1 };
      throw new Error('Invalid token');
    },
  };

  return createApp({
    repository,
    passwords,
    tokens,
    logger: { info() {}, warn() {}, error() {} },
    disableRateLimit: true,
    enableDocs: false,
    ...appOptions,
  });
}
