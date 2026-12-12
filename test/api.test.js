import assert from 'node:assert/strict';
import { test } from 'node:test';

import request from 'supertest';

import { createApp } from '../src/app.js';
import { createPasswordService, createTokenService } from '../src/server.js';
import HttpException from '../src/utils/HttpException.utils.js';

const base = '/api/v1/users';
const admin = { id: 1, username: 'admin', role: 'Admin' };
const member = { id: 2, username: 'member', role: 'SuperUser' };
const auth = (req, role = 'admin') => req.set('Authorization', `Bearer ${role}`);
const valid = {
  username: 'alice',
  first_name: 'Alice',
  last_name: 'Smith',
  email: 'alice@example.com',
  password: 'password123',
  confirm_password: 'password123',
  age: 30,
};
function appWith(overrides = {}, options = {}) {
  const repository = {
    findById: async (id) => [admin, member].find((user) => user.id === Number(id)) ?? null,
    findAuthUser: async (id) => {
      const user = await repository.findById(id);
      return user && { auth_version: 1, ...user };
    },
    findByUsername: async (name) => [admin, member].find((user) => user.username === name) ?? null,
    list: async () => [admin, member],
    findCredentials: async () => ({ ...member, password: 'hash:password123', auth_version: 1 }),
    create: async () => 2,
    update: async () => true,
    delete: async () => true,
    ...overrides,
  };
  return createApp({
    repository,
    passwords: {
      hash: async (value) => `hash:${value}`,
      compare: async (value, hash) => hash === `hash:${value}`,
    },
    tokens: {
      sign: () => 'member',
      verify: (token) => {
        if (token === 'admin') return { sub: '1' };
        if (token === 'member') return { sub: '2' };
        throw new Error('Invalid token');
      },
    },
    logger: { error() {} },
    disableRateLimit: true,
    enableDocs: false,
    ...options,
  });
}

test('health checks readiness, hides errors and returns 503', async () => {
  await request(appWith()).get('/health').expect(200, { status: 'ok' });
  await request(
    appWith(
      {},
      {
        checkHealth: async () => {
          throw new Error('private');
        },
      },
    ),
  )
    .get('/health')
    .expect(503);
});

test('liveness stays available when readiness fails', async () => {
  let checks = 0;
  const app = appWith(
    {},
    {
      checkHealth: async () => {
        checks++;
        throw new Error('dependency unavailable');
      },
    },
  );

  await request(app).get('/health').expect(503);
  await request(app).get('/live').expect('Cache-Control', 'no-store').expect(200, { status: 'ok' });
  assert.equal(checks, 1);
});

test('registration rejects role injection and password mismatch', async () => {
  const app = appWith();
  await request(app)
    .post(base)
    .send({ ...valid, role: 'Admin' })
    .expect(400);
  await request(app)
    .post(base)
    .send({ ...valid, confirm_password: 'wrong' })
    .expect(400);
  await request(app).post(base).send(valid).expect(201);
});

test('authentication and admin-only directory access', async () => {
  const app = appWith();
  await request(app).get(base).expect(401);
  await auth(request(app).get(base), 'invalid').expect(401);
  await auth(request(app).get(base), 'member').expect(403);
  await auth(request(app).get(`${base}/id/2`), 'member').expect(403);
  await auth(request(app).get(`${base}/username/admin`), 'member').expect(403);
  await auth(request(app).get(`${base}/whoami`), 'member').expect(200, member);
  await auth(request(app).get(base)).expect(200);
});

test('pagination uses sanitized integers and validates bounds', async () => {
  let captured;
  const app = appWith({
    list: async (options) => {
      captured = options;
      return [];
    },
  });
  await auth(request(app).get(`${base}?limit=5&after=2`)).expect(200);
  assert.deepEqual(captured, { limit: 5, after: 2 });
  await auth(request(app).get(base)).expect(200);
  assert.deepEqual(captured, { limit: 100, after: 0 });
  await auth(request(app).get(`${base}?limit=101`)).expect(400);
});

test('login never returns password and invalid login returns 401', async () => {
  const app = appWith();
  const response = await request(app)
    .post(`${base}/login`)
    .send({ email: valid.email, password: valid.password })
    .expect(200);
  assert.equal(response.body.token, 'member');
  assert.equal(response.body.password, undefined);
  await request(app)
    .post(`${base}/login`)
    .send({ email: valid.email, password: 'wrong' })
    .expect(401);
});

test('admin mutations and lookups return documented status codes', async () => {
  const app = appWith();
  await auth(request(app).get(`${base}/id/2`)).expect(200, member);
  await auth(request(app).get(`${base}/username/member`)).expect(200, member);
  await auth(request(app).get(`${base}/id/999`)).expect(404);
  await auth(request(app).patch(`${base}/id/2`), 'member')
    .send({ age: 25 })
    .expect(403);
  await auth(request(app).patch(`${base}/id/2`))
    .send({ age: 25 })
    .expect(200);
  await auth(request(app).delete(`${base}/id/2`)).expect(204);
});

test('invalid JSON and duplicate registration return safe responses', async () => {
  const app = appWith({
    create: async () => {
      throw new HttpException(409, 'Resource already exists');
    },
  });
  await request(app).post(base).set('Content-Type', 'application/json').send('{').expect(400);
  await request(app).post(base).send(valid).expect(409);
  await request(app).get('/missing').expect(404);
});

test('real password and JWT adapters support authentication', async () => {
  const passwords = await createPasswordService(10);
  const hash = await passwords.hash('password123');
  assert.ok(await passwords.compare('password123', hash));
  assert.equal(await passwords.compare('wrong', hash), false);
  assert.equal(await passwords.compare('wrong'), false);
  const tokens = createTokenService({
    secret: 'a'.repeat(48),
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  assert.equal(tokens.verify(tokens.sign(2, 1)).sub, '2');
  assert.throws(() => tokens.verify('invalid'));
});

test('metrics require an explicit token and request IDs are returned', async () => {
  const app = appWith({}, { metricsToken: 'internal-test-token' });
  const response = await request(app).get('/health').expect(200);
  assert.match(response.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  await request(app).get('/metrics').expect(401);
  const metrics = await request(app)
    .get('/metrics')
    .set('Authorization', 'Bearer internal-test-token')
    .expect(200);
  assert.match(metrics.text, /http_request_duration_seconds_count/);
  await request(appWith()).get('/metrics').expect(404);
});

test('API documentation serves the single OpenAPI source only when enabled', async () => {
  const enabled = appWith({}, { enableDocs: true });
  const response = await request(enabled).get('/openapi.json').expect(200);
  assert.equal(response.body.openapi, '3.0.3');
  assert.ok(response.body.paths[base]);
  await request(enabled).get('/api-docs/').expect(200);
  await request(appWith()).get('/openapi.json').expect(404);
});

test('whoami does not expose private fields if a repository accidentally returns them', async () => {
  const app = appWith({
    findById: async () => ({ ...member, password: 'hash', reset_token: 'private' }),
  });
  await auth(request(app).get(`${base}/whoami`), 'member').expect(200, member);
});

test('configured proxy, CORS and successful readiness are supported', async () => {
  let checked = false;
  const app = appWith(
    {},
    {
      trustProxy: 1,
      corsOrigins: ['https://example.com'],
      checkHealth: async () => {
        checked = true;
      },
    },
  );
  const result = await request(app).get('/health').set('Origin', 'https://example.com').expect(200);
  assert.equal(result.headers['access-control-allow-origin'], 'https://example.com');
  assert.equal(app.get('trust proxy'), 1);
  assert.equal(checked, true);
});

test('metrics reject same-length incorrect credentials', async () => {
  await request(appWith({}, { metricsToken: 'abc' }))
    .get('/metrics')
    .set('Authorization', 'Bearer xyz')
    .expect(401);
});

test('registration handles a missing post-insert lookup and rejects malformed bodies', async () => {
  const app = appWith({ findById: async () => null });
  await request(app).post(base).send(valid).expect(201, { message: 'User created' });
  await request(app).post(base).send([]).expect(400);
  await request(app).post(base).send({}).expect(400);
  await request(app)
    .post(base)
    .send({ ...valid, password: 'é'.repeat(37), confirm_password: 'é'.repeat(37) })
    .expect(400);
  await request(app)
    .post(base)
    .send({ ...valid, confirm_password: undefined })
    .expect(400);
});

test('readiness hides non-Error rejections and request body limits are enforced', async () => {
  const app = appWith({}, { checkHealth: () => Promise.reject(null) });
  await request(app).get('/health').expect(503);
  const response = await request(app)
    .post(base)
    .send({ username: 'a'.repeat(33 * 1024) })
    .expect(413);
  assert.equal(response.body.message, 'Request payload too large');
});

test('validation rejects orphan confirmation and oversized login passwords', async () => {
  const app = appWith();
  await auth(request(app).patch(`${base}/id/2`))
    .send({ confirm_password: 'orphan' })
    .expect(400);
  await request(app)
    .post(`${base}/login`)
    .send({ email: valid.email, password: 'é'.repeat(37) })
    .expect(400);
});

test('credential updates revoke prior sessions and expose aggregate auth metrics', async () => {
  const tokens = createTokenService({
    secret: 'session-test-secret'.repeat(3),
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const legacyToken = tokens.sign(member.id, undefined);
  const adminToken = tokens.sign(admin.id, 1);
  let account = { ...member, email: valid.email, password: 'hash:password123', auth_version: 1 };
  const updatedPassword = 'replacement-secret';
  const app = appWith(
    {
      findById: async (id) => (Number(id) === member.id ? account : admin),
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

  const login = (email, password) => request(app).post(`${base}/login`).send({ email, password });
  const whoami = (token) => auth(request(app).get(`${base}/whoami`), token);
  const update = (body) => auth(request(app).patch(`${base}/id/2`), adminToken).send(body);
  await request(app).post(base).send(valid).expect(201);
  await whoami(legacyToken).expect(200);
  const first = await login(valid.email, valid.password).expect(200);

  await update({ age: 34 }).expect(200);
  await whoami(first.body.token).expect(200);
  await update({ password: updatedPassword, confirm_password: updatedPassword }).expect(200);
  await whoami(first.body.token).expect(401);
  await whoami(legacyToken).expect(401);
  await login(valid.email, valid.password).expect(401);
  const second = await login(valid.email, updatedPassword).expect(200);
  const profile = await whoami(second.body.token).expect(200);
  assert.equal(profile.body.auth_version, undefined);
  assert.equal(profile.body.password, undefined);

  const newEmail = 'new@example.com';
  await update({ email: newEmail }).expect(200);
  await whoami(second.body.token).expect(401);
  const final = await login(newEmail, updatedPassword).expect(200);
  await whoami(final.body.token).expect(200);

  const metrics = await auth(request(app).get('/metrics'), 'internal-test-token').expect(200);
  assert.match(metrics.text, /^users_registered_total 1$/m);
  assert.match(metrics.text, /^login_success_total 3$/m);
  assert.match(metrics.text, /^login_failure_total 1$/m);
  assert.doesNotMatch(metrics.text, /example\.com|replacement-secret|auth_version/);
});

test('normalizes international email domains consistently across registration, update and login', async () => {
  const emails = [];
  const email = 'Alice@café.example';
  const normalized = 'alice@xn--caf-dma.example';
  const app = appWith({
    create: async (user) => {
      emails.push(user.email);
      return member.id;
    },
    update: async (_id, user) => {
      emails.push(user.email);
      return true;
    },
    findCredentials: async (value) => {
      emails.push(value);
      return { ...member, auth_version: 1, password: 'hash:password123' };
    },
  });
  await request(app)
    .post(base)
    .send({ ...valid, email })
    .expect(201);
  await auth(request(app).patch(`${base}/id/2`))
    .send({ email })
    .expect(200);
  await request(app).post(`${base}/login`).send({ email, password: valid.password }).expect(200);
  await request(app)
    .post(base)
    .send({ ...valid, email: 'álîce@example.com' })
    .expect(400);
  await request(app)
    .post(base)
    .send({ ...valid, email: 'alice@a\u200c.example' })
    .expect(400);
  assert.deepEqual(emails, [normalized, normalized, normalized]);
});
