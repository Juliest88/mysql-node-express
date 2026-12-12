import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { loadConfig } from '../src/config/index.ts';
import { USER_ROLE } from '../src/modules/users/constants/user-role.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { createDatabase } from '../src/shared/db/index.ts';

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
    const repo = createUserRepository(db);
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
      assert.equal(user.role, USER_ROLE.MEMBER);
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
        code: 'DB_COMMAND_TIMEOUT',
      });
      assert.deepEqual(await db.query('SELECT 1 AS result'), [{ result: 1 }]);
    },
    { timeoutMs: 500 },
  ));

test('concurrent admin deletion and demotion preserve one admin across pools', (t) =>
  withDatabase(async (db) => {
    const indexes = await db.query(
      `SELECT COLUMN_NAME AS columnName FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND INDEX_NAME = 'ix_user_role_id'
       ORDER BY SEQ_IN_INDEX`,
    );
    assert.deepEqual(indexes, [{ columnName: 'role' }, { columnName: 'id' }]);

    const existing = await db.query('SELECT id FROM user WHERE role = ? LIMIT 1', [
      USER_ROLE.ADMIN,
    ]);
    assert.ok(Array.isArray(existing));
    if (existing.length !== 0) {
      t.skip('Requires a disposable integration schema with no preexisting administrators');
      return;
    }

    const repository = createUserRepository(db);
    const competingDb = createDatabase(loadConfig().db);
    const competingRepository = createUserRepository(competingDb);
    const created: number[] = [];
    try {
      async function createAdmin() {
        const username = `it_${randomUUID().slice(0, 16)}`;
        const id = await repository.create({
          username,
          email: `${username}@example.com`,
          first_name: 'Integration',
          last_name: 'Test',
          password: INITIAL_HASH,
        });
        created.push(id);
        assert.equal(await repository.update(id, { role: USER_ROLE.ADMIN }), true);
        return id;
      }

      const first = await createAdmin();
      const second = await createAdmin();
      const results = await Promise.allSettled([
        repository.delete(first),
        competingRepository.update(second, { role: USER_ROLE.MEMBER }),
      ]);

      const winner = results.find((result) => result.status === 'fulfilled');
      const blocked = results.find((result) => result.status === 'rejected');
      assert.ok(winner);
      assert.ok(blocked);
      assert.equal(winner.value, true);
      assert.equal((blocked.reason as { code?: unknown } | null)?.code, 'LAST_ADMIN');
      const remaining = await db.query('SELECT id FROM user WHERE role = ?', [USER_ROLE.ADMIN]);
      assert.ok(Array.isArray(remaining));
      assert.equal(remaining.length, 1);
    } finally {
      // Bypass the guard only to clean up the exact disposable rows created here.
      await Promise.all([
        competingDb.close(),
        ...created.map((id) => db.query('DELETE FROM user WHERE id = ?', [id])),
      ]);
    }
  }));
