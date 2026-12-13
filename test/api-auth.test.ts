import assert from 'node:assert/strict';
import { test } from 'node:test';

import type request from 'supertest';
import supertest from 'supertest';

import type { AppTokenService } from '../src/app.types.ts';
import {
  createPasswordService,
  createTokenService,
} from '../src/modules/auth/infrastructure/auth.adapters.ts';
import type { JwtOptions } from '../src/modules/auth/infrastructure/auth.adapters.types.ts';
import type { PublicUser } from '../src/modules/users/models/user.types.ts';
import { DomainError } from '../src/shared/models/domain-error.ts';
import {
  ADMIN_USER,
  createTestApp,
  MEMBER_USER,
  USERS_BASE,
  VALID_REGISTRATION,
  withBearer,
} from './helpers/api-fixture.ts';

interface TestAccount extends PublicUser {
  password: string;
  auth_version: number;
}

const TEST_JWT_SECRET = 'session-test-secret'.repeat(3);

const createJwtService = (
  secret = 'a'.repeat(48),
  expiresIn: JwtOptions['expiresIn'] = '1h',
): AppTokenService => createTokenService({ secret, algorithm: 'HS256', expiresIn });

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
      .send({ email, password: 'fixture-password123' });

  await api.post(`${USERS_BASE}/login`).send({ email: 'missing@example.com' }).expect(400);
  for (let index = 1; index <= 5; index++) {
    await login('  MISSING@EXAMPLE.COM  ', `192.0.2.${index}`).expect(401);
  }

  const limited = await login('missing@example.com', '192.0.2.6').expect(429);
  assert.deepEqual(limited.body, { type: 'error', status: 429, message: 'Too many requests' });
  assert.match(limited.headers['content-type'] ?? '', /application\/json/);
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
      .send({ email: `account-${index}@example.com`, password: 'fixture-password123' });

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
    api.post(`${USERS_BASE}/login`).send({ email, password: 'fixture-password123' });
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

test('new passwords require fifteen characters while legacy credentials can still log in', async () => {
  const app = createTestApp({
    findCredentials: async () => ({
      ...MEMBER_USER,
      password: 'hash:legacy123',
      auth_version: 1,
    }),
  });
  const api = supertest(app);
  const password = 'a'.repeat(14);
  await api
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, password, confirm_password: password })
    .expect(400);
  await api
    .post(USERS_BASE)
    .send({ ...VALID_REGISTRATION, password: 'a'.repeat(15), confirm_password: 'a'.repeat(15) })
    .expect(202);
  await api
    .post(`${USERS_BASE}/login`)
    .send({ email: MEMBER_USER.email, password: 'legacy123' })
    .expect(200);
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
  const hash = await passwords.hash('fixture-password123');
  assert.ok(await passwords.compare('fixture-password123', hash));
  assert.equal(await passwords.compare('wrong', hash), false);
  assert.equal(await passwords.compare('wrong', undefined), false);

  const tokens = createJwtService();
  assert.equal((await tokens.verify(await tokens.sign(2, 1))).sub, '2');
  assert.throws(() => tokens.verify('invalid'));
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

test('login validates its own fields, normalizes email, and preserves password bytes', async () => {
  const lookups: string[] = [];
  const password = '  fixture-password123  ';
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
    password: 'hash:fixture-password123',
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
