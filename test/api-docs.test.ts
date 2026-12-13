import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';

import type { Express } from 'express';
import express from 'express';
import request from 'supertest';

import spec from '../src/config/openapi.json' with { type: 'json' };
import { mountApiDocs } from '../src/docs/api-docs.ts';
import { USER_PROFILE_LIMITS } from '../src/modules/users/constants/user-profile-limits.constants.ts';
import {
  createTestApp,
  USERS_BASE,
  VALID_REGISTRATION,
  withBearer,
} from './helpers/api-fixture.ts';

/** Creates an isolated temp directory and schedules cleanup when the test finishes. */
const createTempDir = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mysql-docs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Creates an Express app with API docs mounted against the given bundle path. */
const createDocsApp = (scalarBundle: string): Express => {
  const app = express();
  mountApiDocs(app, { scalarBundle });
  return app;
};

test('Scalar routes are served only when a local bundle is installed', async (t) => {
  const directory = createTempDir(t);
  const scalarBundle = join(directory, 'scalar.js');

  await request(createDocsApp(scalarBundle)).get('/reference').expect(404);

  writeFileSync(scalarBundle, '// fixture bundle');
  const app = createDocsApp(scalarBundle);

  const page = await request(app).get('/reference').expect(200);
  assert.match(page.text, /Scalar.createApiReference/);
  assert.match(page.text, /\/openapi.json/);

  await request(app).get('/reference/scalar.js').expect(200, '// fixture bundle');
});

test('OpenAPI documents the same profile limits as user validation for every write path', () => {
  const writes = {
    registration: spec.paths['/api/v1/users'].post,
    adminUpdate: spec.paths['/api/v1/users/id/{id}'].patch,
    selfUpdate: spec.paths['/api/v1/users/me'].patch,
  };

  for (const [operation, write] of Object.entries(writes)) {
    const { properties } = write.requestBody.content['application/json'].schema;
    for (const field of ['first_name', 'last_name'] as const) {
      assert.equal(
        properties[field].minLength,
        USER_PROFILE_LIMITS.name.min,
        `${operation}.${field}: minLength`,
      );
      assert.equal(
        properties[field].maxLength,
        USER_PROFILE_LIMITS.name.max,
        `${operation}.${field}: maxLength`,
      );
    }
    assert.equal(properties.age.minimum, USER_PROFILE_LIMITS.age.min, `${operation}.age: minimum`);
    assert.equal(properties.age.maximum, USER_PROFILE_LIMITS.age.max, `${operation}.age: maximum`);
  }
});

test('OpenAPI describes validation after normalization and password byte limits', () => {
  const registration =
    spec.paths['/api/v1/users'].post.requestBody.content['application/json'].schema;
  const admin =
    spec.paths['/api/v1/users/id/{id}'].patch.requestBody.content['application/json'].schema;
  const profile =
    spec.paths['/api/v1/users/me'].patch.requestBody.content['application/json'].schema;
  const change =
    spec.paths['/api/v1/users/me/password'].patch.requestBody.content['application/json'].schema;
  const login =
    spec.paths['/api/v1/users/login'].post.requestBody.content['application/json'].schema;
  for (const schema of [registration, admin]) {
    assert.match(schema.properties.username.description, /3.to.25.*trim/i);
    assert.match(schema.properties.email.description, /254/);
    assert.match(schema.properties.password.description, /72 UTF-8 bytes/);
    assert.match(schema.properties.confirm_password.description, /match/i);
  }
  for (const schema of [registration, admin, profile]) {
    assert.match(schema.properties.age.description, /integer strings/i);
  }
  assert.match(admin.description, /at least one/i);
  assert.match(admin.properties.confirm_password.description, /required when/i);
  assert.match(change.properties.password.description, /72 UTF-8 bytes/);
  assert.match(change.properties.current_password.description, /72 UTF-8 bytes/);
  assert.match(change.properties.confirm_password.description, /match/i);
  assert.match(login.properties.password.description, /72 UTF-8 bytes/);
  assert.match(login.properties.email.description, /254/);
  const cursor = spec.paths['/api/v1/users'].get.parameters.find(
    (parameter) => parameter.name === 'after',
  );
  assert.match(cursor?.description ?? '', /4294967295/);
});

test('documented request boundaries match the existing routes', async () => {
  const api = request(createTestApp());
  for (const [username, status] of [
    ['ab', 400],
    ['abc', 202],
    ['a'.repeat(25), 202],
    ['a'.repeat(26), 400],
    ['  abc  ', 202],
  ] as const) {
    await api
      .post(USERS_BASE)
      .send({ ...VALID_REGISTRATION, username })
      .expect(status);
  }
  for (const [password, status] of [
    ['é'.repeat(36), 202],
    ['é'.repeat(37), 400],
  ] as const) {
    await api
      .post(USERS_BASE)
      .send({ ...VALID_REGISTRATION, password, confirm_password: password })
      .expect(status);
  }
  for (const [email, status] of [
    [' Alice@Example.com ', 202],
    ['invalid', 400],
  ] as const) {
    await api
      .post(USERS_BASE)
      .send({ ...VALID_REGISTRATION, email })
      .expect(status);
  }
  await withBearer(api.patch(`${USERS_BASE}/id/2`))
    .send({})
    .expect(400);
  await withBearer(api.patch(`${USERS_BASE}/id/2`))
    .send({ age: '25' })
    .expect(200);
  await withBearer(api.patch(`${USERS_BASE}/me`), 'member')
    .send({})
    .expect(400);
  await withBearer(api.patch(`${USERS_BASE}/me`), 'member')
    .send({ age: '25' })
    .expect(200);
  await withBearer(api.patch(`${USERS_BASE}/id/2`))
    .send({ password: VALID_REGISTRATION.password })
    .expect(400);
  await withBearer(api.get(`${USERS_BASE}?after=4294967295`)).expect(200);
  await withBearer(api.get(`${USERS_BASE}?after=4294967296`)).expect(400);
});
