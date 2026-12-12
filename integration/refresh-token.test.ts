import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { test } from 'node:test';

import request from 'supertest';

import { loadConfig } from '../src/config/index.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { main } from '../src/server.ts';
import { createDatabase } from '../src/shared/db/index.ts';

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
    ...loadConfig(),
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
        'UPDATE refresh_tokens SET expires_at = UTC_TIMESTAMP(6) WHERE user_id = ?',
        [userId],
      );
      await refresh(session.refresh_token).expect(401);
    });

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
