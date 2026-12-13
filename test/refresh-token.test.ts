import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';

import request from 'supertest';

import spec from '../src/config/openapi.json' with { type: 'json' };
import {
  REFRESH_TOKEN_BYTES,
  REFRESH_TOKEN_PATTERN,
} from '../src/modules/auth/constants/refresh-token-format.constants.ts';
import { createTokenService } from '../src/modules/auth/infrastructure/auth.adapters.ts';
import { createRefreshTokenRepository } from '../src/modules/auth/repositories/refresh-token.repository.ts';
import { RefreshTokenService } from '../src/modules/auth/services/refresh-token.service.ts';
import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';
import { createApp } from './helpers/create-app.ts';

type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;
type RefreshServiceOptions = ConstructorParameters<typeof RefreshTokenService>[0];
type RefreshStore = RefreshServiceOptions['repository'];
type IssuedSession = Parameters<RefreshStore['issue']>[0];
type RepoOptions = Parameters<typeof createRefreshTokenRepository>[0];
type QueryFn = RepoOptions['query'];
type Statement = Parameters<QueryFn>[0];
type TransactionCallback = Parameters<RepoOptions['withTransaction']>[0];

interface StoredSession extends IssuedSession {
  used: boolean;
}

interface QueryEvent {
  sql: string;
  args?: unknown[];
}

interface FakeRepoResult {
  owner?: { user_id: number };
  user?: { auth_version: number };
  row?: {
    user_id: number;
    auth_version: number;
    family_id: Buffer;
    used: number;
  };
}

const hash = (token: string | Buffer): Buffer => createHash('sha256').update(token).digest();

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
  const entries = new Map<string, StoredSession>();
  const store: RefreshStore = {
    async issue(session: IssuedSession): Promise<void> {
      entries.set(session.hash.toString('hex'), { ...session, used: false });
    },
    async revoke(token: Buffer): Promise<void> {
      const row = entries.get(token.toString('hex'));
      if (!row) return;
      for (const [key, item] of entries) if (item.family.equals(row.family)) entries.delete(key);
    },
    async rotate(current: Buffer, next: Buffer) {
      const row = entries.get(current.toString('hex'));
      if (!row) return null;
      if (row.used || row.authVersion !== user.auth_version) {
        for (const [key, item] of entries) {
          if (item.family.equals(row.family)) entries.delete(key);
        }
        return null;
      }
      row.used = true;
      entries.set(next.toString('hex'), { ...row, used: false });
      return { userId: row.userId, authVersion: row.authVersion };
    },
  };
  const app = createApp({
    repository: {
      findCredentials: async () => user,
      findAuthUser: async () => user,
    } as unknown as AppOptions['repository'],
    passwords: { compare: async () => true } as unknown as AppOptions['passwords'],
    tokens,
    refreshSessions: new RefreshTokenService({ repository: store, tokens }),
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
  const refresh = (refresh_token: string) =>
    api.post('/api/v1/users/refresh').send({ refresh_token }).expect('Cache-Control', 'no-store');
  const { body: first } = await login();
  const { body: other } = await login();
  assert.equal(first.password, undefined);
  assert.equal(first.auth_version, undefined);
  assert.ok(entries.has(hash(first.refresh_token).toString('hex')));
  assert.ok(!entries.has(first.refresh_token));
  const firstClaims = tokens.verify(first.token) as Record<string, unknown>;
  assert.equal(firstClaims.av, 2);
  await api
    .get('/api/v1/users/whoami')
    .set('Authorization', `Bearer ${first.refresh_token}`)
    .expect(401);
  await api.get('/api/v1/users/whoami').set('Authorization', `Bearer ${first.token}`).expect(200);
  await refresh(first.token).expect(400);
  const { body: second } = await refresh(first.refresh_token).expect(200);
  assert.notEqual(first.refresh_token, second.refresh_token);
  const secondClaims = tokens.verify(second.token) as Record<string, unknown>;
  assert.equal(secondClaims.sub, '42');
  await refresh(first.refresh_token).expect(401);
  await refresh(second.refresh_token).expect(401);
  const { body: independent } = await refresh(other.refresh_token).expect(200);
  user.auth_version++;
  await refresh(independent.refresh_token).expect(401);
});

test('logout revokes only the supplied refresh family and is idempotent', async () => {
  const { api, user } = makeSessionApp();
  const login = () =>
    api.post('/api/v1/users/login').send({ email: user.email, password: 'fixture' }).expect(200);
  const { body: first } = await login();
  const { body: other } = await login();
  const refresh = (refresh_token: string) =>
    api.post('/api/v1/users/refresh').send({ refresh_token });
  const logout = (refresh_token: string) =>
    api.post('/api/v1/users/logout').send({ refresh_token });
  const { body: rotated } = await refresh(first.refresh_token).expect(200);

  await logout('invalid').expect(400);
  await logout(first.refresh_token).expect(204).expect('Cache-Control', 'no-store');
  await logout(first.refresh_token).expect(204);
  await refresh(rotated.refresh_token).expect(401);
  await refresh(other.refresh_token).expect(200);
  await api.get('/api/v1/users/whoami').set('Authorization', `Bearer ${first.token}`).expect(200);
});

test('refresh repository binds digests, serializes rotation, and commits family revocation', async () => {
  const inputs = {
    hash: Buffer.alloc(32, 1),
    replacement: Buffer.alloc(32, 2),
    family: Buffer.alloc(16, 3),
  };
  let result: FakeRepoResult = {};
  let affectedRows = 1;
  const events: Array<QueryEvent | string> = [];
  const query = (async ({ text: sql, values }: Statement): Promise<unknown> => {
    const args = [...values];
    events.push({ sql, args });
    if (sql.startsWith('SELECT user_id FROM')) return result.owner ? [result.owner] : [];
    if (sql.startsWith('SELECT auth_version')) return result.user ? [result.user] : [];
    if (sql.startsWith('SELECT user_id, auth_version')) return result.row ? [result.row] : [];
    if (sql.startsWith('INSERT INTO refresh_tokens')) return { affectedRows };
    return [];
  }) as unknown as QueryFn;
  const repository = createRefreshTokenRepository({
    query,
    async withTransaction<T>(fn: TransactionCallback): Promise<T> {
      events.push('begin');
      const output = await fn({ query });
      events.push('commit');
      return output as T;
    },
  });

  await repository.issue({
    hash: inputs.hash,
    family: inputs.family,
    userId: 42,
    authVersion: 2,
    lifetimeSeconds: 604800,
  });
  const firstEvent = events[0] as QueryEvent;
  const secondEvent = events[1] as QueryEvent;
  assert.match(firstEvent.sql, /expires_at <= UTC_TIMESTAMP/);
  assert.deepEqual(secondEvent.args, [inputs.hash, inputs.family, 42, 2, 604800]);

  const rotate = () => repository.rotate(inputs.hash, inputs.replacement);
  assert.equal(await rotate(), null);
  assert.notEqual(events.at(-1), 'commit');

  result = { owner: { user_id: 42 } };
  assert.equal(await rotate(), null);
  assert.match((events.at(-2) as QueryEvent).sql, /FOR UPDATE/);

  result.user = { auth_version: 2 };
  assert.equal(await rotate(), null);
  assert.match((events.at(-2) as QueryEvent).sql, /expires_at > UTC_TIMESTAMP/);

  result.row = { user_id: 42, auth_version: 2, family_id: inputs.family, used: 0 };
  assert.deepEqual(await rotate(), { userId: 42, authVersion: 2 });
  const insertion = events.at(-3) as QueryEvent;
  assert.deepEqual(insertion.args, [inputs.replacement, inputs.hash]);
  assert.match(insertion.sql, /SELECT \?, family_id, user_id, auth_version, expires_at/);
  assert.match(insertion.sql, /WHERE token_hash = \? AND expires_at > UTC_TIMESTAMP\(6\)/);
  assert.match((events.at(-2) as QueryEvent).sql, /SET used = 1/);
  assert.equal(events.at(-1), 'commit');

  affectedRows = 0;
  const service = new RefreshTokenService({
    repository,
    tokens: { sign: () => assert.fail('An expired session must not receive an access token') },
  });
  await assert.rejects(service.refresh('fixture-token'), { code: 'INVALID_REFRESH_TOKEN' });
  assert.match((events.at(-2) as QueryEvent).sql, /^INSERT INTO refresh_tokens/);
  assert.equal(events.at(-1), 'commit');
  affectedRows = 1;

  result.row.used = 1;
  assert.equal(await rotate(), null);
  assert.deepEqual((events.at(-2) as QueryEvent).args, [inputs.family]);
  assert.match((events.at(-2) as QueryEvent).sql, /DELETE FROM/);
  assert.equal(events.at(-1), 'commit');

  result.row.used = 0;
  result.user.auth_version = 3;
  assert.equal(await rotate(), null);
  assert.match((events.at(-2) as QueryEvent).sql, /DELETE FROM/);
  assert.equal(events.at(-1), 'commit');
});

test('refresh repository revokes a family under the same account lock used by rotation', async () => {
  const refreshHash = Buffer.alloc(32, 1);
  const family = Buffer.alloc(16, 2);
  const events: Array<{ sql: string; args?: unknown[] }> = [];
  let ownerExists = false;
  let userExists = false;
  let familyExists = false;
  let transactions = 0;
  const query = (async ({ text: sql, values }: Statement) => {
    const args = [...values];
    events.push({ sql, args });
    if (sql.startsWith('SELECT user_id')) return ownerExists ? [{ user_id: 42 }] : [];
    if (sql.startsWith('SELECT id FROM user')) return userExists ? [{ id: 42 }] : [];
    if (sql.startsWith('SELECT family_id')) return familyExists ? [{ family_id: family }] : [];
    return [];
  }) as QueryFn;
  const repository = createRefreshTokenRepository({
    query,
    async withTransaction<T>(work: TransactionCallback): Promise<T> {
      transactions++;
      return (await work({ query })) as T;
    },
  });

  await repository.revoke(refreshHash);
  assert.equal(transactions, 0);
  ownerExists = true;
  await repository.revoke(refreshHash);
  assert.equal(transactions, 1);
  userExists = true;
  await repository.revoke(refreshHash);
  assert.ok(!events.some(({ sql }) => sql.startsWith('DELETE')));
  familyExists = true;
  events.length = 0;
  await repository.revoke(refreshHash);
  assert.deepEqual(
    events.map(({ args }) => args),
    [[refreshHash], [42], [refreshHash], [family]],
  );
  assert.match(events[1]?.sql ?? '', /FOR UPDATE$/);
  assert.match(events[2]?.sql ?? '', /FOR UPDATE$/);
  assert.match(events[3]?.sql ?? '', /^DELETE FROM refresh_tokens WHERE family_id =/);
});

test('refresh and logout return the same safe validation error for malformed tokens', async () => {
  const { api } = makeSessionApp();
  for (const action of ['refresh', 'logout']) {
    for (const payload of [
      {},
      { refresh_token: 123 },
      { refresh_token: 'fixture-secret' },
      { refresh_token: ['a'.repeat(43)] },
      { refresh_token: `${'a'.repeat(42)}.` },
    ]) {
      const { body, text } = await api
        .post(`/api/v1/users/${action}`)
        .send(payload)
        .expect('Cache-Control', 'no-store')
        .expect(400);
      assert.equal(body.message, 'A valid refresh_token is required');
      assert.equal(body.details, undefined);
      assert.ok(!text.includes('fixture-secret'));
    }
  }
});

test('issued refresh tokens match the OpenAPI format and extra fields remain accepted', async () => {
  const schema = spec.components.schemas.RefreshRequest.properties.refresh_token;
  assert.equal(schema.pattern, REFRESH_TOKEN_PATTERN.source);

  const { api, user } = makeSessionApp();
  const { body: login } = await api
    .post('/api/v1/users/login')
    .send({ email: user.email, password: 'fixture' })
    .expect(200);
  const token: unknown = login.refresh_token;
  assert.ok(typeof token === 'string');
  assert.match(token, REFRESH_TOKEN_PATTERN);
  assert.equal(Buffer.from(token, 'base64url').length, REFRESH_TOKEN_BYTES);

  const { body: refresh } = await api
    .post('/api/v1/users/refresh')
    .send({ refresh_token: login.refresh_token, client_metadata: 'fixture' })
    .expect(200);
  assert.match(refresh.refresh_token, REFRESH_TOKEN_PATTERN);
  await api
    .post('/api/v1/users/logout')
    .send({ refresh_token: refresh.refresh_token, client_metadata: 'fixture' })
    .expect(204);
});

test('ambiguous rotation only reconciles the exact replacement and never retries the mutation', async () => {
  const original = Buffer.alloc(32, 1);
  const replacement = Buffer.alloc(32, 2);
  const timeout = new InfrastructureError('DB_COMMAND_TIMEOUT', 'timeout');
  const unavailable = new InfrastructureError('DB_UNAVAILABLE', 'offline');
  const deadlock = new InfrastructureError('DB_DEADLOCK', 'deadlock');
  for (const scenario of [
    { failure: timeout, rows: [{ user_id: 42, auth_version: 2 }], success: true },
    { failure: unavailable, rows: [], success: false },
    { failure: timeout, rows: [{ user_id: 42 }], success: false },
    { failure: timeout, rows: [{ auth_version: 2 }], success: false },
    { failure: timeout, rows: null, success: false },
    { failure: deadlock, rows: [], success: false },
    { failure: new Error('other'), rows: [], success: false },
  ]) {
    let writes = 0;
    let reconciliationReads = 0;
    const repository = createRefreshTokenRepository({
      query: (async (statement: Statement) => {
        if (statement.text.startsWith('SELECT user_id FROM')) return [{ user_id: 42 }];
        reconciliationReads++;
        assert.deepEqual(statement.values, [replacement, original]);
        assert.match(statement.text, /original.used = 1 AND replacement.used = 0/);
        assert.match(statement.text, /user.auth_version = replacement.auth_version/);
        if (scenario.rows === null) throw new Error('reconciliation unavailable');
        return scenario.rows;
      }) as QueryFn,
      async withTransaction() {
        writes++;
        throw scenario.failure;
      },
    });
    const rotation = repository.rotate(original, replacement);
    if (scenario.success) assert.deepEqual(await rotation, { userId: 42, authVersion: 2 });
    else await assert.rejects(rotation, (error) => error === scenario.failure);
    assert.equal(writes, 1);
    assert.equal(
      reconciliationReads,
      scenario.failure === timeout || scenario.failure === unavailable ? 1 : 0,
    );
  }
});

test('reuse revocation retries only the observed family after a transaction timeout', async () => {
  const family = Buffer.alloc(16, 3);
  const timeout = new InfrastructureError('DB_COMMAND_TIMEOUT', 'timeout');
  let transactions = 0;
  const statements: Statement[] = [];
  const query = (async (statement: Statement) => {
    statements.push(statement);
    if (statement.text.startsWith('SELECT user_id FROM')) return [{ user_id: 42 }];
    if (statement.text.startsWith('SELECT auth_version')) return [{ auth_version: 2 }];
    if (statement.text.startsWith('SELECT user_id, auth_version'))
      return [{ user_id: 42, auth_version: 2, family_id: family, used: 1 }];
    return [];
  }) as QueryFn;
  const repository = createRefreshTokenRepository({
    query,
    async withTransaction<T>(work: TransactionCallback): Promise<T> {
      const result = await work({ query });
      if (++transactions === 1) throw timeout;
      return result as T;
    },
  });
  assert.equal(await repository.rotate(Buffer.alloc(32, 1), Buffer.alloc(32, 2)), null);
  assert.equal(transactions, 2);
  assert.deepEqual(statements.at(-1)?.values, [family, 42]);
  assert.match(statements.at(-1)?.text ?? '', /DELETE FROM refresh_tokens/);
  assert.ok(!statements.some((statement) => statement.text.startsWith('INSERT')));
});

test('logout retries an idempotent revocation once on transient transaction failure', async () => {
  for (const failure of [
    new InfrastructureError('DB_COMMAND_TIMEOUT', 'timeout'),
    new InfrastructureError('DB_UNAVAILABLE', 'offline'),
    new InfrastructureError('DB_DEADLOCK', 'deadlock'),
    new InfrastructureError('DB_ACQUIRE_TIMEOUT', 'pool busy'),
    new Error('unexpected'),
    new InfrastructureError('DATABASE_CONFLICT', 'unexpected conflict'),
  ]) {
    let attempts = 0;
    const family = Buffer.alloc(16, 2);
    const refreshHash = Buffer.alloc(32, 1);
    const statements: Statement[] = [];
    const query = (async (statement: Statement) => {
      statements.push(statement);
      if (statement.text.startsWith('SELECT user_id')) return [{ user_id: 42 }];
      if (statement.text.startsWith('SELECT id FROM user')) return [{ id: 42 }];
      if (statement.text.startsWith('SELECT family_id')) return [{ family_id: family }];
      return [];
    }) as QueryFn;
    const transient =
      failure instanceof InfrastructureError && failure.code !== 'DATABASE_CONFLICT';
    const repository = createRefreshTokenRepository({
      query,
      async withTransaction<T>(work: TransactionCallback): Promise<T> {
        if (++attempts === 1) throw failure;
        return (await work({ query })) as T;
      },
    });
    const operation = repository.revoke(refreshHash);
    if (transient) await operation;
    else await assert.rejects(operation, (error) => error === failure);
    assert.equal(attempts, transient ? 2 : 1);
    const deletes = statements.filter(({ text }) => text.startsWith('DELETE FROM refresh_tokens'));
    assert.equal(deletes.length, transient ? 1 : 0);
    if (transient) {
      assert.deepEqual(deletes[0]?.values, [family]);
      assert.deepEqual(
        statements.map(({ values }) => [...values]),
        [[refreshHash], [42], [refreshHash], [family]],
      );
      assert.match(statements[1]?.text ?? '', /FOR UPDATE$/);
      assert.match(statements[2]?.text ?? '', /FOR UPDATE$/);
    }
  }
});
