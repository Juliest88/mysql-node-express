import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createAuth } from '../src/middleware/auth.middleware.js';
import { createUserRepository } from '../src/repositories/user.repository.js';
import { createUserService } from '../src/services/user.service.js';

const PASSWORD_ADAPTER = {
  hash: async (plain) => `hash:${plain}`,
  compare: async (plain, hash) => hash === `hash:${plain}`,
};

const TOKEN_ADAPTER = {
  sign: (id) => `token:${id}`,
  verify: () => ({ user_id: '1' }),
};

const bearerHeader = (value) => ({ headers: { authorization: value } });

function runMiddleware(middleware, req) {
  return new Promise((resolve, reject) => {
    middleware(req, {}, (err) => {
      if (err) reject(err);
      else resolve(req);
    });
  });
}

describe('UserService', () => {
  test('registration hashes password and discards supplied role and confirm_password', async () => {
    let saved;
    const service = createUserService({
      repository: {
        create: async (data) => {
          saved = data;
          return 1;
        },
        findById: async (id) => ({ id, username: saved.username, role: 'SuperUser' }),
      },
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
    });

    const created = await service.register({
      username: 'test',
      first_name: 'Test',
      last_name: 'User',
      email: 'test@example.com',
      password: 'secret',
      role: 'Admin',
      confirm_password: 'secret',
    });

    assert.equal(saved.password, 'hash:secret');
    assert.equal(saved.role, undefined);
    assert.equal(saved.confirm_password, undefined);
    assert.equal(created.id, 1);
  });

  test('login strips password hash and signs token', async () => {
    const service = createUserService({
      repository: {
        findCredentials: async () => ({ id: 1, username: 'alice', password: 'hash:secret' }),
      },
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
    });

    assert.deepEqual(await service.login({ email: 'a@b.com', password: 'secret' }), {
      id: 1,
      username: 'alice',
      token: 'token:1',
    });

    await assert.rejects(service.login({ email: 'a@b.com', password: 'wrong' }), {
      status: 401,
      message: 'Invalid credentials',
    });
  });

  test('missing user login returns identical 401 error', async () => {
    const service = createUserService({
      repository: { findCredentials: async () => null },
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
    });

    await assert.rejects(service.login({ email: 'missing@b.com', password: 'wrong' }), {
      status: 401,
      message: 'Invalid credentials',
    });
  });

  test('missing update and delete return 404', async () => {
    const service = createUserService({
      repository: {
        update: async () => false,
        delete: async () => false,
      },
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
    });

    await assert.rejects(service.update(1, { username: 'new' }), {
      status: 404,
      message: 'User not found',
    });
    await assert.rejects(service.remove(1), {
      status: 404,
      message: 'User not found',
    });
  });
});

describe('UserRepository', () => {
  test('binds user input and excludes password from listing', async () => {
    let lastCall;
    const repo = createUserRepository(async (...args) => {
      lastCall = args;
      return [];
    });

    await repo.list({ limit: 10, after: 5 });
    assert.doesNotMatch(lastCall[0], /password|SELECT \*/i);
    assert.deepEqual(lastCall[1], [5, 10]);

    await repo.findByUsername("' OR 1=1");
    assert.deepEqual(lastCall[1], ["' OR 1=1"]);

    await assert.rejects(repo.update(1, { 'role = 1; --': 'Admin' }), TypeError);
  });

  test('registration SQL always assigns SuperUser regardless of input role', async () => {
    let capturedArgs;
    const repo = createUserRepository(async (...data) => {
      capturedArgs = data;
      return { insertId: 42 };
    });

    const id = await repo.create({
      username: 'a',
      password: 'hash',
      first_name: 'abc',
      last_name: 'def',
      email: 'a@b.com',
      role: 'Admin',
    });

    assert.equal(id, 42);
    assert.equal(capturedArgs[1].at(-1), 'SuperUser');
  });
});

describe('Auth Middleware', () => {
  test('non-admin cannot bypass role check even on own account', async () => {
    const auth = createAuth({
      repository: { findAuthUser: async () => ({ id: 1, role: 'SuperUser', auth_version: 1 }) },
      tokens: TOKEN_ADAPTER,
    });

    await assert.rejects(
      runMiddleware(auth('Admin'), {
        ...bearerHeader('Bearer token'),
        params: { id: '1' },
      }),
      { status: 403, message: 'Forbidden' },
    );
  });

  test('database errors are forwarded rather than mislabeled as invalid credentials', async () => {
    const auth = createAuth({
      repository: {
        findAuthUser: async () => {
          throw new Error('database down');
        },
      },
      tokens: TOKEN_ADAPTER,
    });

    await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer token')), /database down/);
  });
});

test('service rejects empty updates and hashes changed passwords', async () => {
  const service = createUserService({
    repository: {
      update: async (id, updates) => {
        assert.equal(id, 1);
        assert.deepEqual(updates, { password: 'hash:new-password' });
        return true;
      },
      findById: async () => ({ id: 1, password: 'hash:new-password' }),
      findByUsername: async () => null,
    },
    passwords: PASSWORD_ADAPTER,
    tokens: TOKEN_ADAPTER,
  });

  await assert.rejects(service.update(1, { age: undefined }), { status: 400 });
  await assert.rejects(service.byUsername('missing'), { status: 404 });
  assert.deepEqual(
    await service.update(1, {
      password: 'new-password',
      confirm_password: 'new-password',
      age: undefined,
    }),
    { id: 1 },
  );
});

test('authentication rejects malformed headers, expired tokens and invalid identities', async () => {
  for (const authorization of ['Basic token', 'Bearer token extra']) {
    const auth = createAuth({ repository: {}, tokens: TOKEN_ADAPTER });
    await assert.rejects(runMiddleware(auth(), bearerHeader(authorization)), { status: 401 });
  }

  const expired = createAuth({
    repository: {},
    tokens: {
      verify() {
        throw Object.assign(new Error('expired'), { name: 'TokenExpiredError' });
      },
    },
  });
  await assert.rejects(runMiddleware(expired(), bearerHeader('Bearer token')), {
    status: 401,
    message: 'Token expired',
  });

  for (const payload of [null, {}, { sub: '0' }, { id: '1.5' }, { user_id: 'invalid' }]) {
    const auth = createAuth({ repository: {}, tokens: { verify: () => payload } });
    await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer token')), {
      status: 401,
      message: 'Invalid token',
    });
  }

  const missing = createAuth({
    repository: { findAuthUser: async () => null },
    tokens: { verify: () => ({ id: 1 }) },
  });
  await assert.rejects(runMiddleware(missing(), bearerHeader('Bearer token')), {
    status: 401,
  });
});

test('authentication accepts each supported identity claim and normalizes bearer casing', async () => {
  for (const payload of [{ user_id: 1 }, { id: 1 }, { sub: '1' }]) {
    const user = { id: 1, role: 'Admin', auth_version: 1 };
    const auth = createAuth({
      repository: {
        findAuthUser: async (id) => {
          assert.equal(id, 1);
          return user;
        },
      },
      tokens: {
        verify: (token) => {
          assert.equal(token, 'fixture');
          return payload;
        },
      },
    });
    const req = await runMiddleware(auth('Admin'), bearerHeader(' bearer fixture '));
    assert.deepEqual(req.currentUser, user);
  }

  const auth = createAuth({ repository: {}, tokens: { verify: () => Promise.reject(null) } });
  await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer fixture')), {
    status: 401,
    message: 'Invalid token',
  });
});
