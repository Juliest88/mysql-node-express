import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';

import request from 'supertest';

import { loadIntegrationConfig } from '../scripts/integration-config.ts';
import { createRefreshTokenRepository } from '../src/modules/auth/repositories/refresh-token.repository.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { main } from '../src/server.ts';
import { createDatabase } from '../src/shared/db/index.ts';
import { sql } from '../src/shared/db/sql.ts';
import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';

const integration = loadIntegrationConfig();

const PASSWORD = 'fixture-password-123!';

/** Boots the app with a throwaway user, runs `run`, then always cleans up. */
type RegisteredFixture = {
  api: ReturnType<typeof request>;
  database: ReturnType<typeof createDatabase>;
  repo: ReturnType<typeof createUserRepository>;
  userId: number;
  email: string;
};

async function withRegisteredUser(run: (fixture: RegisteredFixture) => Promise<void>) {
  const config = {
    ...integration,
    port: 0,
    bcryptRounds: 4,
    redisUrl: undefined,
    enableDocs: false,
  };
  const database = createDatabase(config.db);
  const repo = createUserRepository(database);
  // main closes the database itself if startup fails.
  const server = await main({ config, database, registerShutdown: () => () => {} });
  let userId: number | undefined;

  try {
    const api = request(server);

    const username = `it_${randomUUID().slice(0, 16)}`;
    const email = `${username}@example.com`;
    await api
      .post('/api/v1/users')
      .send({
        username,
        email,
        first_name: 'Integration',
        last_name: 'Refresh',
        password: PASSWORD,
        confirm_password: PASSWORD,
      })
      .expect(202, { message: 'Registration request accepted' });
    const user = await repo.findByUsername(username);
    assert.ok(user);
    userId = user.id;

    await run({ api, database, repo, userId, email });
  } finally {
    try {
      if (userId !== undefined) await repo.delete(userId);
    } finally {
      try {
        await closeServer(server);
      } finally {
        await database.close();
      }
    }
  }
}

function closeServer(server: Server) {
  return new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

test('MySQL-backed refresh sessions', { timeout: 20_000 }, async (t) => {
  await withRegisteredUser(async ({ api, database, repo, userId, email }) => {
    const login = async () => {
      const { body } = await api
        .post('/api/v1/users/login')
        .send({ email, password: PASSWORD })
        .expect(200);
      return body;
    };
    const refresh = (token: string) =>
      api.post('/api/v1/users/refresh').send({ refresh_token: token });
    const whoami = (accessToken: string) =>
      api.get('/api/v1/users/whoami').set('Authorization', `Bearer ${accessToken}`);

    await t.test('rotates once and revokes the session on reuse', async () => {
      const { refresh_token: original } = await login();

      const responses = await Promise.all([refresh(original), refresh(original)]);
      assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);

      const winner = responses.find(({ status }) => status === 200);
      assert.ok(winner);
      assert.notEqual(winner.body.refresh_token, original);
      await refresh(winner.body.refresh_token).expect(401);
    });

    await t.test('rejects an expired session', async () => {
      const session = await login();
      await database.query(
        sql`UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(6) WHERE user_id = ${userId}`,
      );
      await refresh(session.refresh_token).expect(401);
    });

    await t.test(
      'promotion revokes access and refresh tokens issued under the old role',
      async () => {
        const session = await login();
        await repo.update(userId, { role: 'Admin' });
        try {
          await whoami(session.token).expect(401);
          await refresh(session.refresh_token).expect(401);
          const promoted = await login();
          await whoami(promoted.token).expect(200);
        } finally {
          // Restore the exact disposable fixture, even when it is the only admin.
          await database.query(
            sql`UPDATE user SET role = 'Member', auth_version = auth_version + 1 WHERE id = ${userId}`,
          );
        }
      },
    );

    // Runs last because it changes the email that login() uses.
    await t.test('revokes tokens when the email changes', async () => {
      const session = await login();
      const { body: rotated } = await refresh(session.refresh_token).expect(200);
      await whoami(rotated.token).expect(200);

      await repo.update(userId, { email: `changed-${email}` });

      await refresh(rotated.refresh_token).expect(401);
      await whoami(rotated.token).expect(401);
    });
  });
});

test('rotation rejects a refresh token that expires between its locking read and insert', async () =>
  withRegisteredUser(async ({ api, database, email }) => {
    const { body } = await api
      .post('/api/v1/users/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const original = createHash('sha256')
      .update(body.refresh_token as string)
      .digest();
    const replacement = randomBytes(32);

    const repository = createRefreshTokenRepository({
      query: database.query,
      withTransaction: (work) =>
        database.withTransaction(({ query }) =>
          work({
            async query(statement) {
              const rows = await query(statement);
              if (statement.text.includes('expires_at > UTC_TIMESTAMP(6) FOR UPDATE')) {
                assert.ok(Array.isArray(rows) && rows.length === 1);
                // Move the test fixture's deadline into the past between the two statements.
                await query(
                  sql`UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(6) WHERE token_hash = ${original}`,
                );
              }
              return rows;
            },
          }),
        ),
    });

    assert.equal(await repository.rotate(original, replacement), null);
    assert.deepEqual(
      await database.query(sql`SELECT used FROM refresh_tokens WHERE token_hash = ${original}`),
      [{ used: 0 }],
    );
    assert.deepEqual(
      await database.query(sql`SELECT used FROM refresh_tokens WHERE token_hash = ${replacement}`),
      [],
    );
  }));

test('committed refresh rotation is reconciled after a lost acknowledgement without accepting reuse', async () =>
  withRegisteredUser(async ({ api, database, email }) => {
    const { body } = await api
      .post('/api/v1/users/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const original = createHash('sha256')
      .update(body.refresh_token as string)
      .digest();
    const replacement = randomBytes(32);
    const repository = createRefreshTokenRepository({
      query: database.query,
      async withTransaction(work) {
        await database.withTransaction(work);
        throw new InfrastructureError(
          'DB_COMMAND_TIMEOUT',
          'simulated lost acknowledgement after commit',
        );
      },
    });
    const rotated = await repository.rotate(original, replacement);
    assert.ok(rotated);
    const ordinary = createRefreshTokenRepository(database);
    assert.equal(await ordinary.rotate(original, randomBytes(32)), null);
    assert.equal(await ordinary.rotate(replacement, randomBytes(32)), null);
  }));

test('reuse revocation survives a rolled-back transaction deadline', async () =>
  withRegisteredUser(async ({ api, database, email }) => {
    const { body } = await api
      .post('/api/v1/users/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const original = createHash('sha256')
      .update(body.refresh_token as string)
      .digest();
    const replacement = randomBytes(32);
    const ordinary = createRefreshTokenRepository(database);
    assert.ok(await ordinary.rotate(original, replacement));
    let attempts = 0;
    const repository = createRefreshTokenRepository({
      query: database.query,
      withTransaction: (work) =>
        database.withTransaction(async (tx) => {
          const result = await work(tx);
          if (++attempts === 1)
            throw new InfrastructureError('DB_COMMAND_TIMEOUT', 'simulated deadline before commit');
          return result;
        }),
    });
    assert.equal(await repository.rotate(original, randomBytes(32)), null);
    assert.equal(attempts, 2);
    assert.equal(await ordinary.rotate(replacement, randomBytes(32)), null);
  }));
