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
    assert.ok('anyOf' in properties.age, `${operation}.age: integer and integer string`);
    const alternatives = properties.age.anyOf;
    assert.ok(Array.isArray(alternatives));
    assert.deepEqual(alternatives[0], {
      type: 'integer',
      minimum: USER_PROFILE_LIMITS.age.min,
      maximum: USER_PROFILE_LIMITS.age.max,
    });
    assert.equal(alternatives.length, 2);
    assert.equal(alternatives[1]?.type, 'string');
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

test('OpenAPI age string constraints match registration and both update routes', async () => {
  const cases = [
    ['0', true],
    ['150', true],
    ['+025', true],
    ['-00', true],
    ['000150', true],
    ['-1', false],
    ['151', false],
    ['0151', false],
    ['1.5', false],
    ['1e2', false],
    ['', false],
    [' 25 ', false],
    ['+', false],
    ['25\n', false],
  ] as const;
  const paths = [
    spec.paths['/api/v1/users'].post,
    spec.paths['/api/v1/users/id/{id}'].patch,
    spec.paths['/api/v1/users/me'].patch,
  ];
  for (const operation of paths) {
    const age = operation.requestBody.content['application/json'].schema.properties.age;
    assert.ok('anyOf' in age);
    const alternatives = age.anyOf;
    assert.ok(Array.isArray(alternatives));
    const stringRule = alternatives.find((item) => item.type === 'string');
    assert.ok(stringRule && 'pattern' in stringRule && typeof stringRule.pattern === 'string');
    const pattern = new RegExp(stringRule.pattern);
    for (const [value, valid] of cases)
      assert.equal(pattern.test(value), valid, JSON.stringify(value));
  }
  for (const [age, valid] of cases) {
    const api = request(createTestApp());
    await api
      .post(USERS_BASE)
      .send({ ...VALID_REGISTRATION, age })
      .expect(valid ? 202 : 400);
    await withBearer(api.patch(`${USERS_BASE}/id/2`))
      .send({ age })
      .expect(valid ? 200 : 400);
    await withBearer(api.patch(`${USERS_BASE}/me`), 'member')
      .send({ age })
      .expect(valid ? 200 : 400);
  }
});

test('OpenAPI expresses safe raw input bounds and normalized validation rules', () => {
  const registration =
    spec.paths['/api/v1/users'].post.requestBody.content['application/json'].schema;
  const admin =
    spec.paths['/api/v1/users/id/{id}'].patch.requestBody.content['application/json'].schema;
  const login =
    spec.paths['/api/v1/users/login'].post.requestBody.content['application/json'].schema;
  const change =
    spec.paths['/api/v1/users/me/password'].patch.requestBody.content['application/json'].schema;
  for (const schema of [registration, admin]) {
    assert.equal(schema.properties.username.minLength, 3);
    assert.deepEqual(schema.properties.username['x-normalized-length'], { min: 3, max: 25 });
    assert.equal(schema.properties.email['x-normalized-length'].max, 254);
    assert.equal(schema.properties.password.maxLength, 72);
    assert.equal(schema.properties.password['x-max-utf8-bytes'], 72);
    assert.equal(schema.properties.confirm_password.maxLength, 72);
  }
  assert.equal(login.properties.email['x-normalized-length'].max, 254);
  assert.equal(login.properties.password.minLength, 1);
  assert.equal(login.properties.password.maxLength, 72);
  assert.equal(login.properties.password['x-max-utf8-bytes'], 72);
  assert.equal(change.properties.current_password.maxLength, 72);
  assert.equal(change.properties.password.maxLength, 72);
  assert.equal(change.properties.confirm_password.maxLength, 72);
  assert.equal(admin.minProperties, 1);
  assert.deepEqual(admin.anyOf, [
    { required: ['password', 'confirm_password'] },
    { not: { anyOf: [{ required: ['password'] }, { required: ['confirm_password'] }] } },
  ]);
  const cursor = spec.paths['/api/v1/users'].get.parameters.find((p) => p.name === 'after');
  assert.ok(cursor && 'maximum' in cursor.schema);
  assert.equal(cursor.schema.maximum, 4294967295);
});
