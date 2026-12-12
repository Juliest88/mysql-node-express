import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import request from 'supertest';

import { createApp } from '../src/app.ts';
import { createRefreshTokenRepository } from '../src/repositories/refresh-token.repository.ts';
import { createTokenService } from '../src/server.ts';
import { createRefreshTokenService } from '../src/services/refresh-token.service.ts';

const hash = (token) => createHash('sha256').update(token).digest();

function makeSessionApp() {
  const user = {
    id: 42,
    auth_version: 2,
    password: 'test-hash',
    username: 'test-user',
    email: 'test@example.com',
  };
  const tokens = createTokenService({
    secret: 'fixture-only'.repeat(4),
    algorithm: 'HS256',
    expiresIn: '15m',
  });
  const entries = new Map();
  const store = {
    async issue(session) {
      entries.set(session.hash.toString('hex'), { ...session, used: false });
    },
    async rotate(current, next) {
      const row = entries.get(current.toString('hex'));
      if (!row) return null;
      if (row.used || row.authVersion !== user.auth_version) {
        for (const [key, item] of entries) if (item.family.equals(row.family)) entries.delete(key);
        return null;
      }
      row.used = true;
      entries.set(next.toString('hex'), { ...row, used: false });
      return row;
    },
  };
  const app = createApp({
    repository: { findCredentials: async () => user, findAuthUser: async () => user },
    passwords: { compare: async () => true },
    tokens,
    refreshSessions: createRefreshTokenService({ repository: store, tokens }),
    enableDocs: false,
    disableRateLimit: true,
  });
  return { api: request(app), entries, user, tokens };
}

test('login and refresh return no-store token pairs; reuse clears only its token family', async () => {
  const { api, entries, user, tokens } = makeSessionApp();
  const login = () =>
    api
      .post('/api/v1/users/login')
      .send({ email: user.email, password: 'test-password' })
      .expect('Cache-Control', 'no-store')
      .expect(200);
  const refresh = (refresh_token) =>
    api.post('/api/v1/users/refresh').send({ refresh_token }).expect('Cache-Control', 'no-store');
  const { body: first } = await login();
  const { body: other } = await login();
  assert.equal(first.password, undefined);
  assert.equal(first.auth_version, undefined);
  assert.ok(entries.has(hash(first.refresh_token).toString('hex')));
  assert.ok(!entries.has(first.refresh_token));
  assert.equal(tokens.verify(first.token).av, 2);
  await api
    .get('/api/v1/users/whoami')
    .set('Authorization', `Bearer ${first.refresh_token}`)
    .expect(401);
  await api.get('/api/v1/users/whoami').set('Authorization', `Bearer ${first.token}`).expect(200);
  await refresh(first.token).expect(400);
  const { body: second } = await refresh(first.refresh_token).expect(200);
  assert.notEqual(first.refresh_token, second.refresh_token);
  assert.equal(tokens.verify(second.token).sub, '42');
  await refresh(first.refresh_token).expect(401);
  await refresh(second.refresh_token).expect(401);
  const { body: independent } = await refresh(other.refresh_token).expect(200);
  user.auth_version++;
  await refresh(independent.refresh_token).expect(401);
});

test('refresh repository binds digests, serializes rotation, and commits family revocation', async () => {
  const inputs = {
    hash: Buffer.alloc(32, 1),
    replacement: Buffer.alloc(32, 2),
    family: Buffer.alloc(16, 3),
  };
  let result = {};
  const events = [];
  const query = async (sql, args) => {
    events.push({ sql, args });
    if (sql.startsWith('SELECT user_id FROM')) return result.owner ? [result.owner] : [];
    if (sql.startsWith('SELECT auth_version')) return result.user ? [result.user] : [];
    if (sql.startsWith('SELECT user_id, auth_version')) return result.row ? [result.row] : [];
    return [];
  };
  const repository = createRefreshTokenRepository({
    query,
    async withTransaction(fn) {
      events.push('begin');
      const output = await fn({ query });
      events.push('commit');
      return output;
    },
  });

  await repository.issue({
    hash: inputs.hash,
    family: inputs.family,
    userId: 42,
    authVersion: 2,
    lifetimeSeconds: 604800,
  });
  assert.match(events[0].sql, /expires_at <= UTC_TIMESTAMP/);
  assert.deepEqual(events[1].args, [inputs.hash, inputs.family, 42, 2, 604800]);

  const rotate = () => repository.rotate(inputs.hash, inputs.replacement);
  assert.equal(await rotate(), null);
  assert.notEqual(events.at(-1), 'commit');

  result = { owner: { user_id: 42 } };
  assert.equal(await rotate(), null);
  assert.match(events.at(-2).sql, /FOR UPDATE/);

  result.user = { auth_version: 2 };
  assert.equal(await rotate(), null);
  assert.match(events.at(-2).sql, /expires_at > UTC_TIMESTAMP/);

  result.row = { user_id: 42, auth_version: 2, family_id: inputs.family, used: 0 };
  assert.deepEqual(await rotate(), { userId: 42, authVersion: 2 });
  assert.deepEqual(events.at(-3).args, [inputs.replacement, inputs.hash]);
  assert.match(events.at(-2).sql, /SET used = 1/);
  assert.equal(events.at(-1), 'commit');

  result.row.used = 1;
  assert.equal(await rotate(), null);
  assert.deepEqual(events.at(-2).args, [inputs.family]);
  assert.match(events.at(-2).sql, /DELETE FROM/);
  assert.equal(events.at(-1), 'commit');

  result.row.used = 0;
  result.user.auth_version = 3;
  assert.equal(await rotate(), null);
  assert.match(events.at(-2).sql, /DELETE FROM/);
  assert.equal(events.at(-1), 'commit');
});
