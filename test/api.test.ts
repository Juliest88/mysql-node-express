import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Express } from 'express';
import type request from 'supertest';
import supertest from 'supertest';

import type { AppPasswordHasher, AppTokenService, AppUserRepository } from '../src/app.types.ts';
import {
  createPasswordService,
  createTokenService,
} from '../src/modules/auth/infrastructure/auth.adapters.ts';
import type { JwtOptions } from '../src/modules/auth/infrastructure/auth.adapters.types.ts';
import { createUserController } from '../src/modules/users/controllers/user.controller.ts';
import type { PublicUser } from '../src/modules/users/models/user.types.ts';
import type { UserUseCases } from '../src/modules/users/services/user.ports.ts';
import type { UserPage } from '../src/modules/users/services/user.types.ts';
import { DomainError } from '../src/shared/models/domain-error.ts';
import { createApp, type CreateAppOptions } from './helpers/create-app.ts';

interface TestAccount extends PublicUser {
  password: string;
  auth_version: number;
}

const USERS_BASE = '/api/v1/users';
const ADMIN_USER: PublicUser = {
  id: 1,
  username: 'admin',
  first_name: 'Admin',
  last_name: 'User',
  email: 'admin@example.com',
  role: 'Admin',
  age: 35,
};
const MEMBER_USER: PublicUser = {
  id: 2,
  username: 'member',
  first_name: 'Member',
  last_name: 'User',
  email: 'member@example.com',
  role: 'Member',
  age: 28,
};
const TEST_JWT_SECRET = 'session-test-secret'.repeat(3);

const VALID_REGISTRATION = {
  username: 'alice',
  first_name: 'Alice',
  last_name: 'Smith',
  email: 'alice@example.com',
  password: 'password123',
  confirm_password: 'password123',
  age: 30,
} as const;

const withBearer = (req: request.Test, token = 'admin'): request.Test =>
  req.set('Authorization', `Bearer ${token}`);

const createJwtService = (
  secret = 'a'.repeat(48),
  expiresIn: JwtOptions['expiresIn'] = '1h',
): AppTokenService => createTokenService({ secret, algorithm: 'HS256', expiresIn });

function createTestApp(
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
      password: 'hash:password123',
      auth_version: 1,
    }),
    findPasswordById: async () => ({ password: 'hash:password123', auth_version: 1 }),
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

test('login limits a normalized account across IPs after validation, including unknown accounts', async () => {
  const lookups: string[] = [];
  const app = createTestApp(
    {
      findCredentials: async (email) => {
        lookups.push(email);
        return null;
      },
    },
    { disableRateLimit: false, trustProxy: ['loopback'] },
  );
  const api = supertest(app);
  const login = (email: string, address: string) =>
    api
      .post(`${USERS_BASE}/login`)
      .set('X-Forwarded-For', address)
      .send({ email, password: 'password123' });

  await api.post(`${USERS_BASE}/login`).send({ email: 'missing@example.com' }).expect(400);
  for (let index = 1; index <= 5; index++) {
    await login('  MISSING@EXAMPLE.COM  ', `192.0.2.${index}`).expect(401);
  }

  const limited = await login('missing@example.com', '192.0.2.6').expect(429);
  assert.match(limited.headers['ratelimit-policy'] ?? '', /"login-account"; q=5; w=300/);
  const retryAfter = Number(limited.headers['retry-after']);
  assert.ok(retryAfter > 0 && retryAfter <= 300);

  await login('other@example.com', '192.0.2.6').expect(401);
  assert.deepEqual(lookups, [...Array<string>(5).fill('missing@example.com'), 'other@example.com']);
});

test('login retains the IP quota when every request targets a different account', async () => {
  const app = createTestApp({ findCredentials: async () => null }, { disableRateLimit: false });
  const api = supertest(app);
  const login = (index: number) =>
    api
      .post(`${USERS_BASE}/login`)
      .send({ email: `account-${index}@example.com`, password: 'password123' });

  for (let index = 1; index <= 10; index++) await login(index).expect(401);
  await login(11).expect(429);
});

test('login account keys are digests and a store failure stops authentication', async () => {
  const accountKeys: string[] = [];
  const app = createTestApp(
    {
      findCredentials: async () => assert.fail('account limiter must run before authentication'),
    },
    {
      disableRateLimit: false,
      redis: {
        async sendCommand(args) {
          if (args[0] === 'SCRIPT') return 'fake-sha';
          const key = args[3];
          if (key?.startsWith('ratelimit:login-account:')) {
            accountKeys.push(key);
            throw new Error('private store failure');
          }
          return [1, 1000];
        },
      },
    },
  );

  const api = supertest(app);
  const login = (email: string) =>
    api.post(`${USERS_BASE}/login`).send({ email, password: 'password123' });
  await login(' Alice@Example.com ').expect(503, {
    type: 'error',
    status: 503,
    message: 'Service unavailable',
  });
  await login('alice@example.com').expect(503);
  await login('different@example.com').expect(503);

  assert.equal(accountKeys.length, 3);
  const [first, normalized, other] = accountKeys;
  assert.ok(first && normalized && other);
  assert.match(first, /^ratelimit:login-account:[a-f0-9]{64}$/);
  assert.equal(first, normalized);
  assert.notEqual(first, other);
});

test('health checks readiness, hides errors and returns 503', async () => {
  await supertest(createTestApp()).get('/health').expect(200, { status: 'ok' });

  const failing = createTestApp(
    {},
    {
      checkHealth: async () => {
        throw new Error('private');
      },
    },
  );
  await supertest(failing).get('/health').expect(503);
});

test('liveness stays available when readiness fails', async () => {
  let checks = 0;
  const app = createTestApp(
    {},
    {
      checkHealth: async () => {
        checks++;
        throw new Error('dependency unavailable');
      },
    },
  );

  await supertest(app).get('/health').expect(503);
  await supertest(app)
    .get('/live')
    .expect('Cache-Control', 'no-store')
    .expect(200, { status: 'ok' });
  assert.equal(checks, 1);
});

test('registration rejects role injection and password mismatch', async () => {
  const app = createTestApp();

  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, role: 'Admin' })
    .expect(400);
  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, confirm_password: 'wrong' })
    .expect(400);
  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(202);
});

test('authentication and admin-only directory access', async () => {
  const app = createTestApp();

  await supertest(app).get(USERS_BASE).expect(401);
  await withBearer(supertest(app).get(USERS_BASE), 'invalid').expect(401);
  await withBearer(supertest(app).get(USERS_BASE), 'member').expect(403);
  await withBearer(supertest(app).get(`${USERS_BASE}/id/2`), 'member').expect(403);
  await withBearer(supertest(app).get(`${USERS_BASE}/username/admin`), 'member').expect(403);
  await withBearer(supertest(app).get(`${USERS_BASE}/whoami`), 'member').expect(200, MEMBER_USER);
  await withBearer(supertest(app).get(USERS_BASE)).expect(200);
});

test('pagination uses sanitized integers and validates bounds', async () => {
  let captured: UserPage | undefined;
  const app = createTestApp({
    list: async (options) => {
      captured = options;
      return [];
    },
  });

  await withBearer(supertest(app).get(`${USERS_BASE}?limit=5&after=2`)).expect(200);
  assert.deepEqual(captured, { limit: 5, after: 2 });

  await withBearer(supertest(app).get(USERS_BASE)).expect(200);
  assert.deepEqual(captured, { limit: 100, after: 0 });

  await withBearer(supertest(app).get(`${USERS_BASE}?limit=101`)).expect(400);
});

test('login never returns password and invalid login returns 401', async () => {
  const app = createTestApp();

  const response = await supertest(app)
    .post(`${USERS_BASE}/login`)
    .send({ email: VALID_REGISTRATION.email, password: VALID_REGISTRATION.password })
    .expect(200);
  assert.equal(response.body.token, 'member');
  assert.equal(response.body.password, undefined);

  await supertest(app)
    .post(`${USERS_BASE}/login`)
    .send({ email: VALID_REGISTRATION.email, password: 'wrong' })
    .expect(401);
});

test('admin mutations and lookups return documented status codes', async () => {
  const app = createTestApp();

  await withBearer(supertest(app).get(`${USERS_BASE}/id/2`)).expect(200, MEMBER_USER);
  await withBearer(supertest(app).get(`${USERS_BASE}/username/member`)).expect(200, MEMBER_USER);
  await withBearer(supertest(app).get(`${USERS_BASE}/id/999`)).expect(404);
  await withBearer(supertest(app).patch(`${USERS_BASE}/id/2`), 'member')
    .send({ age: 25 })
    .expect(403);
  await withBearer(supertest(app).patch(`${USERS_BASE}/id/2`))
    .send({ age: 25 })
    .expect(200);
  await withBearer(supertest(app).delete(`${USERS_BASE}/id/2`)).expect(204);
});

test('registration responds identically for new accounts and duplicate identities', async () => {
  const expected = { message: 'Registration request accepted' };
  const app = createTestApp();
  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(202, expected);

  for (const message of ['Email is already registered', 'Username is already taken']) {
    const duplicate = createTestApp({
      create: async () => {
        throw new DomainError('USER_CONFLICT', message);
      },
    });
    await supertest(duplicate).post(USERS_BASE).send(VALID_REGISTRATION).expect(202, expected);
  }

  await supertest(app)
    .post(USERS_BASE)
    .set('Content-Type', 'application/json')
    .send('{')
    .expect(400);
  await supertest(app).get('/missing').expect(404);
});

test('registration does not swallow infrastructure failures', async () => {
  const app = createTestApp({
    create: async () => {
      throw new Error('private database error');
    },
  });
  await supertest(app)
    .post(USERS_BASE)
    .send(VALID_REGISTRATION)
    .expect(500, { type: 'error', status: 500, message: 'Internal server error' });
});

test('real password and JWT adapters support authentication', async () => {
  const passwords = await createPasswordService(10);
  const hash = await passwords.hash('password123');
  assert.ok(await passwords.compare('password123', hash));
  assert.equal(await passwords.compare('wrong', hash), false);
  assert.equal(await passwords.compare('wrong', undefined), false);

  const tokens = createJwtService();
  assert.equal((await tokens.verify(await tokens.sign(2, 1))).sub, '2');
  assert.throws(() => tokens.verify('invalid'));
});

test('metrics require an explicit token and request IDs are returned', async () => {
  const app = createTestApp({}, { metricsToken: 'internal-test-token' });

  const response = await supertest(app).get('/health').expect(200);
  const requestId = response.headers['x-request-id'];
  assert.ok(requestId);
  assert.match(requestId, /^[0-9a-f-]{36}$/);

  await supertest(app).get('/metrics').expect(401);
  const metrics = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  assert.match(metrics.text, /http_request_duration_seconds_count/);

  await supertest(createTestApp()).get('/metrics').expect(404);
});

test('HTTP logs and metrics group route templates by method, not request URLs', async () => {
  const operations: unknown[] = [];
  const app = createTestApp(
    {},
    {
      metricsToken: 'internal-test-token',
      logger: { info: (_message, meta) => operations.push(meta), warn() {}, error() {} },
    },
  );

  const lookup = `${USERS_BASE}/id/`;
  await withBearer(supertest(app).get(`${lookup}1?token=private-query-marker`)).expect(200);
  await withBearer(supertest(app).get(`${lookup}2`)).expect(200);
  await withBearer(supertest(app).head(`${lookup}2`)).expect(200);
  await withBearer(supertest(app).get(USERS_BASE)).expect(200);
  await supertest(app).get('/private-path-marker').expect(404);

  const { text } = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  const count = 'http_request_duration_seconds_count';
  assert.ok(text.includes(`${count}{status="200",method="GET",route="/api/v1/users/id/:id"} 2`));
  assert.ok(text.includes(`${count}{status="200",method="HEAD",route="/api/v1/users/id/:id"} 1`));
  assert.ok(text.includes(`${count}{status="200",method="GET",route="/api/v1/users"} 1`));
  assert.ok(text.includes(`${count}{status="404",method="GET",route="unmatched"} 1`));

  const logs = JSON.stringify(operations);
  assert.match(logs, /"method":"GET","route":"\/api\/v1\/users\/id\/:id"/);
  assert.match(logs, /"method":"HEAD","route":"\/api\/v1\/users\/id\/:id"/);
  assert.match(logs, /"method":"GET","route":"\/api\/v1\/users"/);
  assert.doesNotMatch(text + logs, /private-(?:query|path)-marker|\/id\/[12]/);
});

test('API documentation serves the single OpenAPI source only when enabled', async () => {
  const enabled = createTestApp({}, { enableDocs: true });

  const response = await supertest(enabled).get('/openapi.json').expect(200);
  assert.equal(response.body.openapi, '3.0.3');
  assert.ok(response.body.paths[USERS_BASE]);
  await supertest(enabled).get('/api-docs/').expect(200);

  await supertest(createTestApp()).get('/openapi.json').expect(404);
});

test('whoami does not expose private fields if a repository accidentally returns them', async () => {
  const app = createTestApp({
    findById: async () =>
      ({ ...MEMBER_USER, password: 'hash', reset_token: 'private' }) as PublicUser,
  });

  await withBearer(supertest(app).get(`${USERS_BASE}/whoami`), 'member').expect(200, MEMBER_USER);
});

test('configured proxy, CORS and successful readiness are supported', async () => {
  let checked = false;
  const app = createTestApp(
    {},
    {
      trustProxy: 1,
      corsOrigins: ['https://example.com'],
      checkHealth: async () => {
        checked = true;
      },
    },
  );

  const result = await supertest(app)
    .get('/health')
    .set('Origin', 'https://example.com')
    .expect(200);
  assert.equal(result.headers['access-control-allow-origin'], 'https://example.com');
  assert.equal(app.get('trust proxy'), 1);
  assert.equal(checked, true);
});

test('metrics reject same-length incorrect credentials', async () => {
  await withBearer(
    supertest(createTestApp({}, { metricsToken: 'abc' })).get('/metrics'),
    'xyz',
  ).expect(401);
});

test('registration never reads an account back and rejects malformed bodies', async () => {
  const app = createTestApp({
    findById: async () => assert.fail('Registration must not read an account back'),
  });
  const oversizedPassword = 'é'.repeat(37);

  await supertest(app)
    .post(USERS_BASE)
    .send(VALID_REGISTRATION)
    .expect(202, { message: 'Registration request accepted' });
  await supertest(app).post(USERS_BASE).send([]).expect(400);
  await supertest(app).post(USERS_BASE).send({}).expect(400);
  await supertest(app)
    .post(USERS_BASE)
    .send({
      ...VALID_REGISTRATION,
      password: oversizedPassword,
      confirm_password: oversizedPassword,
    })
    .expect(400);
  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, confirm_password: undefined })
    .expect(400);
});

test('readiness hides non-Error rejections and request body limits are enforced', async () => {
  const app = createTestApp({}, { checkHealth: () => Promise.reject(null) });

  await supertest(app).get('/health').expect(503);
  const response = await supertest(app)
    .post(USERS_BASE)
    .send({ username: 'a'.repeat(33 * 1024) })
    .expect(413);
  assert.equal(response.body.message, 'Request payload too large');
});

test('validation rejects orphan confirmation and oversized login passwords', async () => {
  const app = createTestApp();

  await withBearer(supertest(app).patch(`${USERS_BASE}/id/2`))
    .send({ confirm_password: 'orphan' })
    .expect(400);
  await supertest(app)
    .post(`${USERS_BASE}/login`)
    .send({ email: VALID_REGISTRATION.email, password: 'é'.repeat(37) })
    .expect(400);
});

test('login validates its own fields, normalizes email, and preserves password bytes', async () => {
  const lookups: string[] = [];
  const password = '  password123  ';
  const api = supertest(
    createTestApp({
      findCredentials: async (email) => {
        lookups.push(email);
        return { ...MEMBER_USER, auth_version: 1, password: `hash:${password}` };
      },
    }),
  );

  const credentials = { email: '  MEMBER@EXAMPLE.COM ', password };
  await api
    .post(`${USERS_BASE}/login`)
    .send({ ...credentials, first_name: 'Not a login field' })
    .expect(400);
  await api.post(`${USERS_BASE}/login`).send({ email: credentials.email }).expect(400);
  assert.deepEqual(lookups, []);

  const response = await api.post(`${USERS_BASE}/login`).send(credentials).expect(200);
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(lookups, ['member@example.com']);
});

test('credential updates revoke prior sessions and expose aggregate auth metrics', async () => {
  const tokens = createJwtService(TEST_JWT_SECRET);
  const legacyToken = await tokens.sign(MEMBER_USER.id, undefined);
  const adminToken = await tokens.sign(ADMIN_USER.id, 1);
  let account: TestAccount = {
    ...MEMBER_USER,
    email: VALID_REGISTRATION.email,
    password: 'hash:password123',
    auth_version: 1,
  };
  const updatedPassword = 'replacement-secret';

  const app = createTestApp(
    {
      findById: async (id) => (Number(id) === MEMBER_USER.id ? account : ADMIN_USER),
      findCredentials: async (email) => (email === account.email ? account : null),
      update: async (_id, changes) => {
        account = {
          ...account,
          ...changes,
          auth_version: account.auth_version + Number(Boolean(changes.password || changes.email)),
        };
        return true;
      },
    },
    { tokens, metricsToken: 'internal-test-token' },
  );

  const login = (email: string, password: string): request.Test =>
    supertest(app).post(`${USERS_BASE}/login`).send({ email, password });
  const whoami = (token: string): request.Test =>
    withBearer(supertest(app).get(`${USERS_BASE}/whoami`), token);
  const update = (body: Record<string, unknown>): request.Test =>
    withBearer(supertest(app).patch(`${USERS_BASE}/id/2`), adminToken).send(body);

  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(202);
  await whoami(legacyToken).expect(200);
  const first = await login(VALID_REGISTRATION.email, VALID_REGISTRATION.password).expect(200);

  await update({ age: 34 }).expect(200);
  await whoami(first.body.token).expect(200);

  await update({ password: updatedPassword, confirm_password: updatedPassword }).expect(200);
  await whoami(first.body.token).expect(401);
  await whoami(legacyToken).expect(401);
  await login(VALID_REGISTRATION.email, VALID_REGISTRATION.password).expect(401);

  const second = await login(VALID_REGISTRATION.email, updatedPassword).expect(200);
  const profile = await whoami(second.body.token).expect(200);
  assert.equal(profile.body.auth_version, undefined);
  assert.equal(profile.body.password, undefined);

  const newEmail = 'new@example.com';
  await update({ email: newEmail }).expect(200);
  await whoami(second.body.token).expect(401);
  const final = await login(newEmail, updatedPassword).expect(200);
  await whoami(final.body.token).expect(200);

  const metrics = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  assert.match(metrics.text, /^users_registered_total 1$/m);
  assert.match(metrics.text, /^login_success_total 3$/m);
  assert.match(metrics.text, /^login_failure_total 1$/m);
  assert.doesNotMatch(metrics.text, /example\.com|replacement-secret|auth_version/);
});

test('normalizes international email domains consistently across registration, update and login', async () => {
  const emails: string[] = [];
  const email = 'Alice@café.example';
  const normalized = 'alice@xn--caf-dma.example';

  const app = createTestApp({
    create: async (user) => {
      emails.push(user.email);
      return MEMBER_USER.id;
    },
    update: async (_id, user) => {
      if (user.email) emails.push(user.email);
      return true;
    },
    findCredentials: async (value) => {
      emails.push(value);
      return { ...MEMBER_USER, auth_version: 1, password: 'hash:password123' };
    },
  });

  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, email })
    .expect(202);
  await withBearer(supertest(app).patch(`${USERS_BASE}/id/2`))
    .send({ email })
    .expect(200);
  await supertest(app)
    .post(`${USERS_BASE}/login`)
    .send({ email, password: VALID_REGISTRATION.password })
    .expect(200);
  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, email: 'álîce@example.com' })
    .expect(400);
  await supertest(app)
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, email: 'alice@a\u200c.example' })
    .expect(400);

  assert.deepEqual(emails, [normalized, normalized, normalized]);
});

test('admin cannot delete or demote their own account; old ordinary roles normalize at the boundary', async () => {
  let updates: unknown;
  const api = supertest(
    createTestApp({
      update: async (_id, values) => {
        updates = values;
        return true;
      },
      delete: async () => assert.fail('self-delete must not reach the repository'),
    }),
  );
  await withBearer(api.delete(`${USERS_BASE}/id/1`)).expect(409);
  await withBearer(api.patch(`${USERS_BASE}/id/1`))
    .send({ role: 'Member' })
    .expect(409);
  assert.equal(updates, undefined);

  await withBearer(api.patch(`${USERS_BASE}/id/2`))
    .send({ role: 'SuperUser' })
    .expect(200);
  assert.deepEqual(updates, { role: 'Member' });
});

test('members update only their own public profile fields', async () => {
  let updated = MEMBER_USER;
  let writes = 0;
  const app = createTestApp({
    findById: async (id) => (id === MEMBER_USER.id ? updated : null),
    update: async (id, changes) => {
      assert.equal(id, MEMBER_USER.id);
      assert.deepEqual(changes, { age: 41, first_name: 'Updated' });
      writes++;
      updated = { ...updated, first_name: 'Updated', age: 41 };
      return true;
    },
  });

  await supertest(app).patch(`${USERS_BASE}/me`).send({ age: 41 }).expect(401);
  for (const invalid of [
    { id: ADMIN_USER.id, first_name: 'Updated' },
    { role: 'Admin' },
    { email: 'changed@example.com' },
    { password: 'wrongtarget' },
    { age: [41] },
    {},
  ]) {
    await withBearer(supertest(app).patch(`${USERS_BASE}/me`), 'member')
      .send(invalid)
      .expect(400);
  }
  await withBearer(supertest(app).patch(`${USERS_BASE}/me`), 'member')
    .send({ first_name: ' Updated ', age: 41 })
    .expect('Cache-Control', 'no-store')
    .expect(200, { ...MEMBER_USER, first_name: 'Updated', age: 41 });
  assert.equal(writes, 1);
});

test('self-service password change validates the current password and invalidates the old access token', async () => {
  let credential = { password: 'hash:password123', auth_version: 1 };
  let writes = 0;
  const app = createTestApp({
    findAuthUser: async (id) =>
      id === MEMBER_USER.id ? { ...MEMBER_USER, auth_version: credential.auth_version } : null,
    findPasswordById: async (id) => {
      assert.equal(id, MEMBER_USER.id);
      return credential;
    },
    replacePassword: async (id, version, password) => {
      assert.equal(id, MEMBER_USER.id);
      assert.equal(version, credential.auth_version);
      assert.equal(password, 'hash:new-password123');
      writes++;
      credential = { password, auth_version: version + 1 };
      return true;
    },
  });
  const sendPassword = (body: object) =>
    withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member').send(body);
  const input = {
    current_password: 'password123',
    password: 'new-password123',
    confirm_password: 'new-password123',
  };

  await supertest(app).patch(`${USERS_BASE}/me/password`).send(input).expect(401);
  for (const invalid of [
    { ...input, current_password: undefined },
    { ...input, password: undefined, confirm_password: undefined },
    { ...input, confirm_password: 'wrong' },
    { ...input, current_password: 'é'.repeat(37) },
    { ...input, password: 'é'.repeat(37), confirm_password: 'é'.repeat(37) },
  ]) {
    await sendPassword(invalid).expect(400);
  }
  await sendPassword({ ...input, current_password: 'wrong' }).expect(401);
  await sendPassword(input).expect(204).expect('Cache-Control', 'no-store');
  await withBearer(supertest(app).get(`${USERS_BASE}/whoami`), 'member').expect(401);
  assert.equal(writes, 1);
});

test('simultaneous self-service password changes never overwrite the committed winner', async () => {
  let authVersion = 1;
  let compareReads = 0;
  const readTogether = Promise.withResolvers<void>();
  const app = createTestApp({
    findPasswordById: async () => {
      if (++compareReads === 2) readTogether.resolve();
      await readTogether.promise;
      return { password: 'hash:password123', auth_version: 1 };
    },
    replacePassword: async (_id, expectedVersion) => {
      if (expectedVersion !== authVersion) return false;
      authVersion++;
      return true;
    },
  });
  const changeTo = (password: string) =>
    withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member').send({
      current_password: 'password123',
      password,
      confirm_password: password,
    });
  const results = await Promise.all([changeTo('updatedPassword1'), changeTo('updatedPassword2')]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [204, 401]);
  assert.equal(authVersion, 2);
});

test('a credential change during password snapshot loading requires signing in again', async () => {
  const app = createTestApp({
    findPasswordById: async () => ({ password: 'hash:password123', auth_version: 2 }),
    replacePassword: async () => assert.fail('must not write with a stale session'),
  });
  await withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member')
    .send({
      current_password: 'password123',
      password: 'new-password123',
      confirm_password: 'new-password123',
    })
    .expect(401);
});

test('self-service controllers require authenticated account state independently of input', async () => {
  const controller = createUserController({} as UserUseCases);
  const invoke = (method: typeof controller.updateProfile) =>
    method(
      { body: { id: MEMBER_USER.id } } as Parameters<typeof method>[0],
      {} as Parameters<typeof method>[1],
    );
  await assert.rejects(invoke(controller.updateProfile), { status: 401 });
  await assert.rejects(invoke(controller.changePassword), { status: 401 });
});
