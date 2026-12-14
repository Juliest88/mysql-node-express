import assert from 'node:assert/strict';
import { test } from 'node:test';

import express from 'express';
import supertest from 'supertest';

import { createUserController } from '../src/modules/users/controllers/user.controller.ts';
import { validateId } from '../src/modules/users/middleware/validators/user-validator.middleware.ts';
import type { PublicUser } from '../src/modules/users/models/user.types.ts';
import type { UserUseCases } from '../src/modules/users/services/user.ports.ts';
import { UserService } from '../src/modules/users/services/user.service.ts';
import type { UserPage } from '../src/modules/users/services/user.types.ts';
import {
  ADMIN_USER,
  createTestApp,
  MEMBER_USER,
  USERS_BASE,
  VALID_REGISTRATION,
  withBearer,
} from './helpers/api-fixture.ts';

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

test('authenticated quotas follow the account across different IP addresses', async () => {
  const app = createTestApp(
    {},
    { disableRateLimit: false, trustProxy: ['loopback'], requestLimit: 2 },
  );
  const request = (ip: string, token: string) =>
    withBearer(supertest(app).get(`${USERS_BASE}/whoami`), token).set('X-Forwarded-For', ip);
  await request('192.0.2.1', 'member').expect(200);
  await request('192.0.2.2', 'member').expect(200);
  await request('192.0.2.3', 'member').expect(429, {
    type: 'error',
    status: 429,
    message: 'Too many requests',
  });
  const admin = await request('192.0.2.3', 'admin').expect(200);
  assert.deepEqual(admin.body, ADMIN_USER);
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
  assert.deepEqual(captured, { limit: 6, after: 2 });

  await withBearer(supertest(app).get(USERS_BASE)).expect(200);
  assert.deepEqual(captured, { limit: 101, after: 0 });

  await withBearer(supertest(app).get(`${USERS_BASE}?limit=101`)).expect(400);
});

test('pagination keeps the array contract and advertises only a real next page', async () => {
  const app = createTestApp({
    list: async ({ after }) => (after === 0 ? [ADMIN_USER, MEMBER_USER] : [MEMBER_USER]),
  });
  const api = supertest(app);
  const first = await withBearer(api.get(`${USERS_BASE}?limit=1`)).expect(200, [ADMIN_USER]);
  assert.equal(first.headers.link, '<?limit=1&after=1>; rel="next"');
  const last = await withBearer(api.get(`${USERS_BASE}?limit=1&after=1`)).expect(200, [
    MEMBER_USER,
  ]);
  assert.equal(last.headers.link, undefined);
});

test('security audit events correlate mutations with request IDs without credential values', async () => {
  const events: unknown[] = [];
  const requestIds: Array<string | undefined> = [];
  const app = createTestApp(
    {
      update: async (_id, _updates, _actorId, requestId) => {
        requestIds.push(requestId);
        return true;
      },
      delete: async (_id, _actorId, requestId) => {
        requestIds.push(requestId);
        return true;
      },
      replacePassword: async (_id, _version, _hash, requestId) => {
        requestIds.push(requestId);
        return true;
      },
    },
    {
      logger: {
        info(message, details) {
          if (message === 'Security audit') events.push(details);
        },
        warn() {},
        error() {},
      },
    },
  );
  const api = supertest(app);
  const password = 'new-fixture-password';
  const updated = await withBearer(api.patch(`${USERS_BASE}/id/2`))
    .send({ password, confirm_password: password })
    .expect(200);
  const deleted = await withBearer(api.delete(`${USERS_BASE}/id/2`)).expect(204);
  const changed = await withBearer(api.patch(`${USERS_BASE}/me/password`), 'member')
    .send({ current_password: 'fixture-password123', password, confirm_password: password })
    .expect(204);
  const ids = [updated, deleted, changed].map(({ headers }) => headers['x-request-id']);
  for (const id of ids) assert.match(id ?? '', /^[0-9a-f-]{36}$/);
  assert.deepEqual(requestIds, ids);
  assert.deepEqual(events, [
    {
      event: 'admin.user.updated',
      actorId: 1,
      targetId: 2,
      fields: ['password'],
      requestId: ids[0],
    },
    { event: 'admin.user.deleted', actorId: 1, targetId: 2, requestId: ids[1] },
    { event: 'user.password.changed', actorId: 2, targetId: 2, requestId: ids[2] },
  ]);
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

test('whoami does not expose private fields if a repository accidentally returns them', async () => {
  const app = createTestApp({
    findById: async () =>
      ({ ...MEMBER_USER, password: 'hash', reset_token: 'private' }) as PublicUser,
  });

  await withBearer(supertest(app).get(`${USERS_BASE}/whoami`), 'member').expect(200, MEMBER_USER);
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
      return { ...MEMBER_USER, auth_version: 1, password: 'hash:fixture-password123' };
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

test('invalid roles stop at the admin PATCH boundary before any update', async (t) => {
  const service = t.mock.method(UserService.prototype, 'adminUpdate');
  const update = t.mock.fn(async () => true);
  const api = supertest(createTestApp({ update }));
  for (const role of [
    [],
    ['Member'],
    ['Admin', 'Member'],
    ['Member', 1],
    ['SuperUser'],
    {},
    1,
    null,
    false,
    'Other',
  ]) {
    await withBearer(api.patch(`${USERS_BASE}/id/2`))
      .send({ role })
      .expect(400, {
        type: 'error',
        status: 400,
        message: 'Validation failed',
        details: [{ field: 'role', message: 'role must be one of: Admin, Member' }],
      });
  }
  assert.equal(service.mock.callCount(), 0);
  assert.equal(update.mock.callCount(), 0);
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

  for (const role of ['Admin', 'Member', 'SuperUser']) {
    updates = undefined;
    await withBearer(api.patch(`${USERS_BASE}/id/2`))
      .send({ role })
      .expect(200);
    assert.deepEqual(updates, { role: role === 'SuperUser' ? 'Member' : role });
  }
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
  let credential = { password: 'hash:fixture-password123', auth_version: 1 };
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
      assert.equal(password, 'hash:new-fixture-password123');
      writes++;
      credential = { password, auth_version: version + 1 };
      return true;
    },
  });
  const sendPassword = (body: object) =>
    withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member').send(body);
  const input = {
    current_password: 'fixture-password123',
    password: 'new-fixture-password123',
    confirm_password: 'new-fixture-password123',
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
      return { password: 'hash:fixture-password123', auth_version: 1 };
    },
    replacePassword: async (_id, expectedVersion) => {
      if (expectedVersion !== authVersion) return false;
      authVersion++;
      return true;
    },
  });
  const changeTo = (password: string) =>
    withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member').send({
      current_password: 'fixture-password123',
      password,
      confirm_password: password,
    });
  const results = await Promise.all([changeTo('updatedPassword1'), changeTo('updatedPassword2')]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [204, 401]);
  assert.equal(authVersion, 2);
});

test('a credential change during password snapshot loading requires signing in again', async () => {
  const app = createTestApp({
    findPasswordById: async () => ({ password: 'hash:fixture-password123', auth_version: 2 }),
    replacePassword: async () => assert.fail('must not write with a stale session'),
  });
  await withBearer(supertest(app).patch(`${USERS_BASE}/me/password`), 'member')
    .send({
      current_password: 'fixture-password123',
      password: 'new-fixture-password123',
      confirm_password: 'new-fixture-password123',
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

test('controller ignores missing or non-string request IDs at the audit boundary', async () => {
  const events: unknown[] = [];
  const service = {
    async adminRemove(actorId: number, id: number, requestId?: string) {
      assert.equal(actorId, ADMIN_USER.id);
      assert.equal(requestId, undefined);
      assert.equal(id, MEMBER_USER.id);
    },
  } as UserUseCases;
  const controller = createUserController(service, {
    info(message, details) {
      assert.equal(message, 'Security audit');
      events.push(details);
    },
  });
  for (const header of [undefined, 123, ['invalid']]) {
    const app = express();
    app.delete('/users/:id', validateId, async (req, res) => {
      if (header !== undefined) res.setHeader('X-Request-ID', header);
      await controller.remove(
        Object.assign(req, { currentUser: { ...ADMIN_USER, auth_version: 1 } }),
        res,
      );
    });
    await supertest(app).delete(`/users/${MEMBER_USER.id}`).expect(204);
  }
  assert.deepEqual(
    events,
    Array.from({ length: 3 }, () => ({
      event: 'admin.user.deleted',
      actorId: 1,
      targetId: 2,
      requestId: undefined,
    })),
  );
});
