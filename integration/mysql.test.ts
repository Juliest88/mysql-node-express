import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { loadConfig } from '../src/config/index.ts';
import { createDatabase } from '../src/db/index.ts';
import { createUserRepository } from '../src/repositories/user.repository.ts';

// Stand-ins for password hashes.
const INITIAL_HASH = 'x'.repeat(60);
const CHANGED_HASH = 'y'.repeat(60);

/** Runs `run` against a ready database and always closes it. */
async function withDatabase(
  run: (db: ReturnType<typeof createDatabase>) => Promise<void>,
  options?: Parameters<typeof createDatabase>[1],
) {
  const db = createDatabase(loadConfig().db, options);
  try {
    await db.ready();
    await run(db);
  } finally {
    await db.close();
  }
}

// Explicit opt-in; creates and cleans up only its own uniquely named row.
test('MySQL repository lifecycle', () =>
  withDatabase(async (db) => {
    const repo = createUserRepository(db.query);
    const username = `it_${randomUUID().slice(0, 16)}`;
    const email = `${username}@example.com`;
    let id: number | undefined;

    const authVersion = async (userId: number) => {
      const user = await repo.findAuthUser(userId);
      assert.ok(user);
      return user.auth_version;
    };

    try {
      const input = {
        username,
        email,
        first_name: 'Integration',
        last_name: 'Test',
        password: INITIAL_HASH,
        role: 'Admin',
      };
      id = await repo.create(input);

      // A caller-supplied role is ignored, and internal columns stay hidden.
      const user = await repo.findById(id);
      assert.ok(user);
      assert.equal(user.role, 'SuperUser');
      assert.equal(Object.hasOwn(user, 'password'), false);
      assert.equal(Object.hasOwn(user, 'auth_version'), false);
      assert.equal((await repo.findByUsername(username))?.id, id);
      assert.equal(await authVersion(id), 1);

      // A profile change keeps the auth version.
      assert.ok(await repo.update(id, { age: 33 }));
      assert.equal((await repo.findById(id))?.age, 33);
      assert.equal(await authVersion(id), 1);

      // A password change bumps it.
      assert.ok(await repo.update(id, { password: CHANGED_HASH }));
      assert.equal((await repo.findCredentials(email))?.auth_version, 2);

      assert.ok(await repo.delete(id));
      assert.equal(await repo.findById(id), null);
      id = undefined;
    } finally {
      if (id !== undefined) await repo.delete(id);
    }
  }));

test('MySQL command deadline discards the stalled connection and allows recovery', () =>
  withDatabase(
    async (db) => {
      await assert.rejects(db.query('SELECT SLEEP(2)'), {
        status: 503,
        code: 'DB_COMMAND_TIMEOUT',
      });
      assert.deepEqual(await db.query('SELECT 1 AS result'), [{ result: 1 }]);
    },
    { timeoutMs: 500 },
  ));
