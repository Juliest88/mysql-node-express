import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { createAuth } from '../src/modules/auth/middleware/auth.middleware.ts';
import { AuthService } from '../src/modules/auth/services/auth.service.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { UserService } from '../src/modules/users/services/user.service.ts';

type UserServiceOptions = ConstructorParameters<typeof UserService>[0];
type UserServiceRepo = UserServiceOptions['repository'];
type UserServicePasswords = UserServiceOptions['passwords'];
type AuthServiceOptions = ConstructorParameters<typeof AuthService>[0];
type UserServiceTokens = AuthServiceOptions['tokens'];
type RegisterInput = Parameters<UserService['register']>[0];
type UserRepoQueryFn = Parameters<typeof createUserRepository>[0]['query'];
type UserRepoCreateInput = Parameters<ReturnType<typeof createUserRepository>['create']>[0];
type UserRepoUpdateInput = Parameters<ReturnType<typeof createUserRepository>['update']>[1];
type AuthOptions = Parameters<typeof createAuth>[0];
type AuthMiddlewareFn = ReturnType<typeof createAuth>;
type AuthRequestHandler = ReturnType<AuthMiddlewareFn>;
type AuthReqArg = Parameters<AuthRequestHandler>[0];
type AuthResArg = Parameters<AuthRequestHandler>[1];
type AuthNextArg = Parameters<AuthRequestHandler>[2];

interface TokenVerifier {
  verify: (token: string) => unknown;
}

interface MockRequest {
  headers?: {
    authorization?: string;
  };
  params?: Record<string, string>;
  currentUser?: unknown;
}

const PASSWORD_ADAPTER: UserServicePasswords = {
  hash: async (plain: string): Promise<string> => `hash:${plain}`,
  compare: async (plain: string, hash: string | undefined): Promise<boolean> =>
    hash === `hash:${plain}`,
};

const TOKEN_ADAPTER: UserServiceTokens & TokenVerifier = {
  sign: (id: string | number): string => `token:${id}`,
  verify: () => ({ sub: '1', av: 1 }),
};

const bearerHeader = (value: string): MockRequest => ({ headers: { authorization: value } });

function runMiddleware(middleware: AuthRequestHandler, req: MockRequest): Promise<MockRequest> {
  return new Promise((resolve, reject) => {
    middleware(
      req as unknown as AuthReqArg,
      {} as unknown as AuthResArg,
      ((err?: unknown) => {
        if (err) reject(err);
        else resolve(req);
      }) as AuthNextArg,
    );
  });
}

describe('UserService', () => {
  test('registration hashes password and discards supplied role and confirm_password', async () => {
    let saved: Record<string, unknown> = {};
    const service = new UserService({
      repository: {
        create: async (data: unknown): Promise<number> => {
          saved = data as Record<string, unknown>;
          return 1;
        },
      } as unknown as UserServiceRepo,
      passwords: PASSWORD_ADAPTER,
    });

    await service.register({
      username: 'test',
      first_name: 'Test',
      last_name: 'User',
      email: 'test@example.com',
      password: 'secret',
      role: 'Admin',
      confirm_password: 'secret',
    } as unknown as RegisterInput);

    assert.equal(saved.password, 'hash:secret');
    assert.equal(saved.role, undefined);
    assert.equal(saved.confirm_password, undefined);
  });

  test('login strips password hash and signs token', async () => {
    const service = new AuthService({
      repository: {
        findCredentials: async () => ({ id: 1, username: 'alice', password: 'hash:secret' }),
      } as unknown as AuthServiceOptions['repository'],
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
      refreshSessions: {
        issue: async () => 'fixture-refresh',
        refresh: async () => assert.fail('unexpected refresh'),
        revoke: async () => assert.fail('unexpected logout'),
      },
    });

    assert.deepEqual(await service.login({ email: 'a@b.com', password: 'secret' }), {
      id: 1,
      username: 'alice',
      token: 'token:1',
      refresh_token: 'fixture-refresh',
    });

    await assert.rejects(service.login({ email: 'a@b.com', password: 'wrong' }), {
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials',
    });
  });

  test('missing user login returns identical 401 error', async () => {
    const service = new AuthService({
      repository: {
        findCredentials: async () => null,
      } as unknown as AuthServiceOptions['repository'],
      passwords: PASSWORD_ADAPTER,
      tokens: TOKEN_ADAPTER,
      refreshSessions: {
        issue: async () => 'fixture-refresh',
        refresh: async () => assert.fail('unexpected refresh'),
        revoke: async () => assert.fail('unexpected logout'),
      },
    });

    await assert.rejects(service.login({ email: 'missing@b.com', password: 'wrong' }), {
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid credentials',
    });
  });

  test('missing update and delete return 404', async () => {
    const service = new UserService({
      repository: {
        update: async () => false,
        delete: async () => false,
      } as unknown as UserServiceRepo,
      passwords: PASSWORD_ADAPTER,
    });

    await assert.rejects(service.adminUpdate(2, 1, { username: 'new' }), {
      code: 'USER_NOT_FOUND',
      message: 'User not found',
    });
    await assert.rejects(service.adminRemove(2, 1), {
      code: 'USER_NOT_FOUND',
      message: 'User not found',
    });
  });
});

describe('UserRepository', () => {
  test('binds user input and excludes password from listing', async () => {
    let lastCall: [string, unknown[] | undefined] = ['', undefined];
    const query = (async ({
      text: sql,
      values,
    }: Parameters<UserRepoQueryFn>[0]): Promise<unknown> => {
      lastCall = [sql, [...values]];
      return [];
    }) as unknown as UserRepoQueryFn;
    const repo = createUserRepository({ query, withTransaction: (work) => work({ query }) });

    await repo.list({ limit: 10, after: 5 });
    assert.doesNotMatch(lastCall[0], /password|SELECT \*/i);
    assert.deepEqual(lastCall[1], [5, 10]);

    await repo.findByUsername("' OR 1=1");
    assert.deepEqual(lastCall[1], ["' OR 1=1"]);

    await assert.rejects(
      repo.update(1, { 'role = 1; --': 'Admin' } as unknown as UserRepoUpdateInput),
      TypeError,
    );
  });

  test('registration SQL always assigns Member regardless of input role', async () => {
    let capturedArgs: [string, unknown[] | undefined] = ['', undefined];
    const query = (async ({
      text: sql,
      values,
    }: Parameters<UserRepoQueryFn>[0]): Promise<unknown> => {
      capturedArgs = [sql, [...values]];
      return { insertId: 42 };
    }) as unknown as UserRepoQueryFn;
    const repo = createUserRepository({ query, withTransaction: (work) => work({ query }) });

    const id = await repo.create({
      username: 'a',
      password: 'hash',
      first_name: 'abc',
      last_name: 'def',
      email: 'a@b.com',
      role: 'Admin',
    } as unknown as UserRepoCreateInput);

    assert.equal(id, 42);
    assert.equal(capturedArgs[1]?.at(-1), 'Member');
  });
});

describe('Auth Middleware', () => {
  test('non-admin cannot bypass role check even on own account', async () => {
    const auth = createAuth({
      repository: {
        findAuthUser: async () => ({ id: 1, role: 'Member', auth_version: 1 }),
      } as unknown as AuthOptions['repository'],
      tokens: TOKEN_ADAPTER as unknown as AuthOptions['tokens'],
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
      } as unknown as AuthOptions['repository'],
      tokens: TOKEN_ADAPTER as unknown as AuthOptions['tokens'],
    });

    await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer token')), /database down/);
  });
});

test('service rejects empty updates and hashes changed passwords', async () => {
  const service = new UserService({
    repository: {
      update: async (id: number, updates: unknown) => {
        assert.equal(id, 1);
        assert.deepEqual(updates, { password: 'hash:new-password' });
        return true;
      },
      findById: async () => ({ id: 1, password: 'hash:new-password' }),
      findByUsername: async () => null,
    } as unknown as UserServiceRepo,
    passwords: PASSWORD_ADAPTER,
  });

  await assert.rejects(service.adminUpdate(2, 1, { age: undefined }), {
    code: 'INVALID_USER_UPDATE',
  });
  await assert.rejects(service.byUsername('missing'), { code: 'USER_NOT_FOUND' });
  assert.deepEqual(
    await service.adminUpdate(2, 1, {
      password: 'new-password',
      age: undefined,
    }),
    { id: 1 },
  );
});

test('authentication rejects malformed headers, expired tokens and invalid identities', async () => {
  for (const authorization of ['Basic token', 'Bearer token extra']) {
    const auth = createAuth({
      repository: {} as AuthOptions['repository'],
      tokens: TOKEN_ADAPTER as unknown as AuthOptions['tokens'],
    });
    await assert.rejects(runMiddleware(auth(), bearerHeader(authorization)), { status: 401 });
  }

  const expired = createAuth({
    repository: {} as AuthOptions['repository'],
    tokens: {
      verify() {
        throw Object.assign(new Error('expired'), { name: 'TokenExpiredError' });
      },
    } as unknown as AuthOptions['tokens'],
  });
  await assert.rejects(runMiddleware(expired(), bearerHeader('Bearer token')), {
    status: 401,
    message: 'Token expired',
  });

  const invalidPayloads: unknown[] = [
    null,
    {},
    { sub: '0' },
    { id: '1.5' },
    { user_id: 'invalid' },
  ];
  for (const payload of invalidPayloads) {
    const auth = createAuth({
      repository: {} as AuthOptions['repository'],
      tokens: { verify: () => payload } as unknown as AuthOptions['tokens'],
    });
    await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer token')), {
      status: 401,
      message: 'Invalid token',
    });
  }

  const missing = createAuth({
    repository: { findAuthUser: async () => null } as unknown as AuthOptions['repository'],
    tokens: { verify: () => ({ sub: '1', av: 1 }) } as unknown as AuthOptions['tokens'],
  });
  await assert.rejects(runMiddleware(missing(), bearerHeader('Bearer token')), {
    status: 401,
  });
});

test('authentication accepts canonical claims and normalizes bearer casing', async () => {
  for (const payload of [{ sub: '1', av: 1 }]) {
    const user = { id: 1, role: 'Admin', auth_version: 1 };
    const auth = createAuth({
      repository: {
        findAuthUser: async (id: number) => {
          assert.equal(id, 1);
          return user;
        },
      } as unknown as AuthOptions['repository'],
      tokens: {
        verify: (token: string) => {
          assert.equal(token, 'fixture');
          return payload;
        },
      } as unknown as AuthOptions['tokens'],
    });
    const req = await runMiddleware(auth('Admin'), bearerHeader(' bearer fixture '));
    assert.deepEqual(req.currentUser, user);
  }

  const auth = createAuth({
    repository: {} as AuthOptions['repository'],
    tokens: { verify: () => Promise.reject(null) } as unknown as AuthOptions['tokens'],
  });
  await assert.rejects(runMiddleware(auth(), bearerHeader('Bearer fixture')), {
    status: 401,
    message: 'Invalid token',
  });
});

test('admin user mutations require a valid actor and reject self-demotion and self-deletion', async () => {
  const unexpected = async (): Promise<never> => assert.fail('must not write a user');
  const service = new UserService({
    repository: { update: unexpected, delete: unexpected } as unknown as UserServiceRepo,
    passwords: PASSWORD_ADAPTER,
  });

  await assert.rejects(service.adminUpdate(5, 5, { role: 'Member' }), {
    code: 'SELF_ADMIN_CHANGE',
  });
  await assert.rejects(service.adminRemove(5, 5), { code: 'SELF_ADMIN_CHANGE' });

  // JavaScript callers can bypass TypeScript; the service still fails closed.
  await assert.rejects(
    Reflect.apply(service.adminUpdate, service, [undefined, 5, { role: 'Member' }]),
    TypeError,
  );
  await assert.rejects(service.adminRemove(0, 5), TypeError);
});
