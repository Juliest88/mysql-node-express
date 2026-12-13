import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { loadIntegrationConfig } from '../scripts/integration-config.ts';
import { USER_ROLE } from '../src/modules/users/constants/user-role.constants.ts';
import { createUserRepository } from '../src/modules/users/repositories/user.repository.ts';
import { createDatabase } from '../src/shared/db/index.ts';
import { sql } from '../src/shared/db/sql.ts';
import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';

const integration = loadIntegrationConfig();

// Stand-ins for password hashes.
const INITIAL_HASH = 'x'.repeat(60);
const CHANGED_HASH = 'y'.repeat(60);

/** Runs `run` against a ready database and always closes it. */
async function withDatabase(
  run: (db: ReturnType<typeof createDatabase>) => Promise<void>,
  options?: Parameters<typeof createDatabase>[1],
) {
  const db = createDatabase(integration.db, options);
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
      await assert.rejects(db.query(sql`SELECT SLEEP(2)`), {
        code: 'DB_COMMAND_TIMEOUT',
      });
      assert.deepEqual(await db.query(sql`SELECT 1 AS result`), [{ result: 1 }]);
    },
    { timeoutMs: 500 },
  ));

test('concurrent admin deletion and demotion preserve one admin across pools', () =>
  withDatabase(async (db) => {
    const indexes = await db.query(
      sql`SELECT COLUMN_NAME AS columnName FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND INDEX_NAME = 'ix_user_role_id'
       ORDER BY SEQ_IN_INDEX`,
    );
    assert.deepEqual(indexes, [{ columnName: 'role' }, { columnName: 'id' }]);

    const existing = await db.query(
      sql`SELECT id FROM user WHERE role = ${USER_ROLE.ADMIN} LIMIT 1`,
    );
    assert.ok(Array.isArray(existing));
    assert.equal(existing.length, 0, 'Expected a disposable database without administrators');

    const repository = createUserRepository(db);
    const competingDb = createDatabase(integration.db);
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
      const remaining = await db.query(sql`SELECT id FROM user WHERE role = ${USER_ROLE.ADMIN}`);
      assert.ok(Array.isArray(remaining));
      assert.equal(remaining.length, 1);
      const revoked = results[0]?.status === 'fulfilled' ? first : second;
      const active = revoked === first ? second : first;
      await assert.rejects(repository.update(active, { age: 42 }, revoked), {
        code: 'ADMIN_REQUIRED',
      });
      await assert.rejects(repository.delete(active, revoked), { code: 'ADMIN_REQUIRED' });
    } finally {
      // Bypass the guard only to clean up the exact disposable rows created here.
      await Promise.all([
        competingDb.close(),
        ...created.map((id) => db.query(sql`DELETE FROM user WHERE id = ${id}`)),
      ]);
    }
  }));

test('a MySQL deadlock rolls back one transaction without replaying either callback', () =>
  withDatabase(async (db) => {
    const repository = createUserRepository(db);
    const created: number[] = [];
    try {
      for (let index = 0; index < 2; index++) {
        const username = `it_${randomUUID().slice(0, 16)}`;
        created.push(
          await repository.create({
            username,
            email: `${username}@example.com`,
            first_name: 'Deadlock',
            last_name: 'Test',
            password: INITIAL_HASH,
            age: 30,
          }),
        );
      }

      const [first, second] = created;
      assert.ok(first !== undefined && second !== undefined);
      let releaseBoth!: () => void;
      const bothLocked = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      let started = 0;
      let locked = 0;
      const updateBoth = (from: number, to: number) =>
        db.withTransaction(async ({ query }) => {
          started++;
          await query(sql`UPDATE user SET age = age + 1 WHERE id = ${from}`);
          if (++locked === 2) releaseBoth();
          await bothLocked;
          await query(sql`UPDATE user SET age = age + 1 WHERE id = ${to}`);
        });

      // A failed first statement must also release the peer and allow cleanup.
      const results = await Promise.allSettled([
        updateBoth(first, second).catch((error: unknown) => {
          releaseBoth();
          throw error;
        }),
        updateBoth(second, first).catch((error: unknown) => {
          releaseBoth();
          throw error;
        }),
      ]);

      assert.equal(started, 2);
      assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
      const victim = results.find(({ status }) => status === 'rejected');
      assert.ok(victim?.status === 'rejected');
      assert.ok(victim.reason instanceof InfrastructureError);
      assert.equal(victim.reason.code, 'DB_DEADLOCK');
      assert.equal(
        (victim.reason.cause as { code?: unknown } | undefined)?.code,
        'ER_LOCK_DEADLOCK',
      );
      assert.equal((await repository.findById(first))?.age, 31);
      assert.equal((await repository.findById(second))?.age, 31);
    } finally {
      await Promise.all(created.map((id) => repository.delete(id)));
    }
  }));

test('concurrent password changes from the same version commit only once in MySQL', () =>
  withDatabase(async (firstDb) => {
    const first = createUserRepository(firstDb);
    const secondDb = createDatabase(integration.db);
    const second = createUserRepository(secondDb);
    const username = `it_${randomUUID().slice(0, 16)}`;
    let id: number | undefined;

    try {
      const userId = await first.create({
        username,
        email: `${username}@example.com`,
        first_name: 'Password',
        last_name: 'Concurrency',
        password: INITIAL_HASH,
      });
      id = userId;
      const [left, right] = await Promise.all([
        first.findPasswordById(userId),
        second.findPasswordById(userId),
      ]);
      assert.ok(left);
      assert.deepEqual(left, right);
      assert.equal(left.password, INITIAL_HASH);

      const otherHash = 'z'.repeat(60);
      const [firstWon, secondWon] = await Promise.all([
        first.replacePassword(userId, left.auth_version, CHANGED_HASH),
        second.replacePassword(userId, left.auth_version, otherHash),
      ]);
      assert.notEqual(firstWon, secondWon, 'Exactly one database write must succeed');
      const result = {
        password: firstWon ? CHANGED_HASH : otherHash,
        auth_version: left.auth_version + 1,
      };
      assert.deepEqual(await first.findPasswordById(userId), result);
      assert.deepEqual(await second.findPasswordById(userId), result);
    } finally {
      await Promise.all([secondDb.close(), id === undefined ? undefined : first.delete(id)]);
    }
  }));

test('MySQL binds SQL-like input as literal data and protects other rows', () =>
  withDatabase(async (db) => {
    const repo = createUserRepository(db);
    const username = `it_${randomUUID().slice(0, 16)}`;
    const created: number[] = [];
    try {
      for (const suffix of ['a', 'b']) {
        created.push(
          await repo.create({
            username: `${username}_${suffix}`,
            email: `${username}_${suffix}@example.com`,
            first_name: 'Original',
            last_name: 'Test',
            password: INITIAL_HASH,
            age: 30,
          }),
        );
      }
      const [first, second] = created;
      assert.ok(first !== undefined && second !== undefined);
      for (const payload of [
        "' OR 1=1 --",
        "value'; SELECT 1; --",
        String.raw`quote\'/*comment*/`,
      ]) {
        assert.equal(await repo.findByUsername(payload), null);
        assert.equal(await repo.findCredentials(payload), null);
        assert.ok(await repo.update(first, { first_name: payload }));
        assert.equal((await repo.findById(first))?.first_name, payload);
      }
      assert.equal((await repo.findById(second))?.first_name, 'Original');
      assert.equal((await repo.findById(second))?.age, 30);
      await assert.rejects(
        repo.update(first, { 'age = 99 WHERE 1': 99 } as never),
        /Invalid or empty update fields/,
      );
      await assert.rejects(
        repo.update(first, JSON.parse('{"__proto__":{"role":"Admin"}}')),
        /Invalid or empty update fields/,
      );
      assert.equal((await repo.findById(first))?.role, USER_ROLE.MEMBER);
      assert.equal((await repo.findById(first))?.age, 30);
      assert.ok(
        (await repo.list({ after: first - 1, limit: 2 })).some((user) => user.id === first),
      );
    } finally {
      await Promise.all(created.map((id) => repo.delete(id)));
    }
  }));

test('audit insert failure rolls back the password mutation; successful audit is durable', () =>
  withDatabase(async (db) => {
    const repo = createUserRepository(db);
    const username = `it_${randomUUID().slice(0, 16)}`;
    const requestId = randomUUID();
    const id = await repo.create({
      username,
      email: `${username}@example.com`,
      first_name: 'Audit',
      last_name: 'Fixture',
      password: INITIAL_HASH,
    });
    try {
      const failureRepo = createUserRepository({
        query: db.query,
        withTransaction: (work) =>
          db.withTransaction(({ query }) =>
            work({
              query: async (statement) => {
                if (statement.text.startsWith('INSERT INTO audit_events'))
                  throw new Error('simulated audit failure');
                return query(statement);
              },
            }),
          ),
      });
      const before = await repo.findPasswordById(id);
      assert.ok(before);
      await assert.rejects(
        failureRepo.replacePassword(id, before.auth_version, CHANGED_HASH, requestId),
        /simulated audit failure/,
      );
      assert.deepEqual(await repo.findPasswordById(id), before);
      assert.deepEqual(
        await db.query(sql`SELECT id FROM audit_events WHERE request_id = ${requestId}`),
        [],
      );
      assert.equal(
        await repo.replacePassword(id, before.auth_version, CHANGED_HASH, requestId),
        true,
      );
      await repo.delete(id);
      const rows = await db.query(
        sql`SELECT actor_id, target_id, event_type, changed_fields, request_id FROM audit_events WHERE request_id = ${requestId}`,
      );
      assert.ok(Array.isArray(rows));
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0], {
        actor_id: id,
        target_id: id,
        event_type: 'user.password.changed',
        changed_fields: ['password'],
        request_id: requestId,
      });
    } finally {
      await repo.delete(id);
      await db.query(sql`DELETE FROM audit_events WHERE request_id = ${requestId}`);
    }
  }));
