import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { loadConfig } from '../src/config/index.js';
import { createDatabase } from '../src/db/index.js';
import { createUserRepository } from '../src/repositories/user.repository.js';

// Explicit opt-in; creates and cleans up only its own uniquely named row.
test('MySQL repository lifecycle', async () => {
  const db = createDatabase(loadConfig().db);
  const repo = createUserRepository(db.query);
  let id;
  try {
    await db.ready();
    const username = `it_${randomUUID().slice(0, 16)}`;
    id = await repo.create({
      username,
      email: `${username}@example.com`,
      first_name: 'Integration',
      last_name: 'Test',
      password: 'x'.repeat(60),
      role: 'Admin',
    });
    const user = await repo.findById(id);
    assert.equal(user.role, 'SuperUser');
    assert.equal(user.password, undefined);
    assert.equal((await repo.findByUsername(username)).id, id);
    assert.equal(user.auth_version, undefined);
    assert.equal((await repo.findAuthUser(id)).auth_version, 1);
    assert.ok(await repo.update(id, { age: 33 }));
    assert.equal((await repo.findById(id)).age, 33);
    assert.equal((await repo.findAuthUser(id)).auth_version, 1);
    assert.ok(await repo.update(id, { password: 'y'.repeat(60) }));
    assert.equal((await repo.findCredentials(`${username}@example.com`)).auth_version, 2);
    assert.ok(await repo.delete(id));
    assert.equal(await repo.findById(id), null);
    id = undefined;
  } finally {
    try {
      if (id !== undefined) await repo.delete(id);
    } finally {
      await db.close();
    }
  }
});

test('MySQL command deadline discards the stalled connection and allows recovery', async () => {
  const db = createDatabase(loadConfig().db, { timeoutMs: 500 });
  try {
    await db.ready();
    await assert.rejects(db.query('SELECT SLEEP(2)'), { status: 503, code: 'DB_COMMAND_TIMEOUT' });
    assert.deepEqual(await db.query('SELECT 1 AS result'), [{ result: 1 }]);
  } finally {
    await db.close();
  }
});
