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
import type { PublicUser } from '../src/modules/users/models/user.types.ts';
import type { UserPage } from '../src/modules/users/services/user.types.ts';
import HttpException from '../src/shared/utils/HttpException.utils.ts';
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
  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(201);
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

test('invalid JSON and duplicate registration return safe responses', async () => {
  const app = createTestApp({
    create: async () => {
      throw new HttpException(409, 'Resource already exists');
    },
  });

  await supertest(app)
    .post(USERS_BASE)
    .set('Content-Type', 'application/json')
    .send('{')
    .expect(400);
  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(409);
  await supertest(app).get('/missing').expect(404);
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

test('registration handles a missing post-insert lookup and rejects malformed bodies', async () => {
  const app = createTestApp({ findById: async () => null });
  const oversizedPassword = 'é'.repeat(37);

  await supertest(app)
    .post(USERS_BASE)
    .send(VALID_REGISTRATION)
    .expect(201, { message: 'User created' });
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

  await supertest(app).post(USERS_BASE).send(VALID_REGISTRATION).expect(201);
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
    .expect(201);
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
