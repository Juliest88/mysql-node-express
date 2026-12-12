import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { migrate } from '../src/db/migrate.js';

const checksum = createHash('sha256')
  .update(readFileSync(new URL('../src/db/migrations/001-users.sql', import.meta.url)))
  .digest('hex');
const sessionChecksum = createHash('sha256')
  .update(readFileSync(new URL('../src/db/migrations/002-auth-version.sql', import.meta.url)))
  .digest('hex');
function fixture(history = []) {
  const names = ['id', 'username', 'password', 'first_name', 'last_name', 'email', 'role', 'age'];
  const statements = [];
  const connection = {
    async query(sql) {
      statements.push(sql);
      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('information_schema.COLUMNS')) return [names.map((name) => ({ name }))];
      if (sql.includes('SHOW INDEX'))
        return [
          ['id', 'username', 'email'].map((name) => ({
            Column_name: name,
            Key_name: name,
            Non_unique: 0,
            Seq_in_index: 1,
            Sub_part: null,
          })),
        ];
      if (sql.startsWith('SELECT version')) return [history];
      if (sql.includes('ADD COLUMN created_at')) names.push('created_at');
      if (sql.includes('ADD COLUMN updated_at')) names.push('updated_at');
      if (sql.includes('ADD COLUMN auth_version')) names.push('auth_version');
      return [[]];
    },
    async execute(sql, [version, hash]) {
      statements.push(sql);
      history.push({ version, checksum: hash });
    },
  };
  return { connection, statements, history, names };
}
test('legacy migration adds missing timestamps and is repeatable', async () => {
  const { connection, statements, history } = fixture();
  await migrate(connection, 'test_db');
  await migrate(connection, 'test_db');
  assert.deepEqual(history, [
    { version: '001-users', checksum },
    { version: '002-auth-version', checksum: sessionChecksum },
  ]);
  assert.equal(statements.filter((sql) => sql.startsWith('ALTER TABLE')).length, 3);
  assert.equal(statements.filter((sql) => sql.includes('RELEASE_LOCK')).length, 2);
});
test('migration refuses altered checksum and releases lock', async () => {
  const { connection, statements } = fixture([{ version: '001-users', checksum: 'incorrect' }]);
  await assert.rejects(migrate(connection, 'test_db'), /history mismatch/);
  assert.ok(statements.at(-1).includes('RELEASE_LOCK'));
  assert.ok(!statements.some((sql) => sql.startsWith('ALTER TABLE')));
});

test('migration rejects invalid locks without modifying the schema', async () => {
  const { connection, statements } = fixture();
  await assert.rejects(migrate(connection, 'x'.repeat(65)), /too long/);
  assert.deepEqual(statements, []);
  connection.query = async (sql) => {
    assert.match(sql, /GET_LOCK/);
    return [[{ acquired: 0 }]];
  };
  await assert.rejects(migrate(connection, 'test_db'), /lock unavailable/);
});

test('migration rejects missing columns and unsafe unique indexes and releases lock', async () => {
  for (const index of [
    null,
    { Non_unique: 1 },
    { Seq_in_index: 2 },
    { Sub_part: 3 },
    { composite: true },
  ]) {
    const { connection, statements } = fixture();
    const query = connection.query;
    connection.query = async (sql) => {
      const result = await query(sql);
      if (index === null && sql.includes('information_schema.COLUMNS')) {
        return [result[0].filter(({ name }) => name !== 'email')];
      }
      if (index && sql.includes('SHOW INDEX')) {
        const rows = result[0];
        if (index.composite) {
          rows.push({ ...rows[0], Column_name: 'age', Seq_in_index: 2 });
        } else {
          Object.assign(rows[0], index);
        }
      }
      return result;
    };
    await assert.rejects(migrate(connection, 'test_db'), /Unsupported legacy schema/);
    assert.match(statements.at(-1), /RELEASE_LOCK/);
  }
});

test('fresh baseline executes SQL and later migrations run in order', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'mysql-migrations-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const sql = await readFile(
    new URL('../src/db/migrations/001-users.sql', import.meta.url),
    'utf8',
  );
  const extra = 'SELECT 123';
  await writeFile(join(temp, '001-users.sql'), sql);
  await writeFile(join(temp, '002-extra.sql'), extra);
  await writeFile(join(temp, 'ignored.txt'), 'not a migration');
  const { connection, statements, history } = fixture();
  const query = connection.query;
  let fresh = true;
  connection.query = async (statement) => {
    const result = await query(statement);
    if (statement.includes('information_schema.COLUMNS') && fresh) {
      return [[]];
    }
    if (statement === sql) {
      fresh = false;
    }
    return result;
  };
  await migrate(connection, 'test_db', { migrationDirectory: pathToFileURL(`${temp}/`) });
  assert.ok(statements.includes(sql));
  assert.ok(statements.includes(extra));
  assert.deepEqual(
    history.map(({ version }) => version),
    ['001-users', '002-extra'],
  );
});

test('migration refuses unknown versions and incomplete applied schemas', async () => {
  for (const history of [
    [{ version: '999-unknown', checksum }],
    [
      { version: '001-users', checksum },
      { version: '002-unknown', checksum },
    ],
    [{ version: '001-users', checksum }],
  ]) {
    const { connection, statements } = fixture(history);
    await assert.rejects(migrate(connection, 'test_db'), /history mismatch|timestamps missing/);
    assert.match(statements.at(-1), /RELEASE_LOCK/);
  }
});

test('migration records a credential version column left by an interrupted prior run', async () => {
  const { connection, statements, names, history } = fixture([{ version: '001-users', checksum }]);
  names.push('created_at', 'updated_at', 'auth_version');
  await migrate(connection, 'test_db');
  assert.ok(!statements.some((sql) => sql.startsWith('ALTER TABLE')));
  assert.deepEqual(history.at(-1), { version: '002-auth-version', checksum: sessionChecksum });
});

test('migration detects a missing recorded credential version column', async () => {
  const { connection, names } = fixture([
    { version: '001-users', checksum },
    { version: '002-auth-version', checksum: sessionChecksum },
  ]);
  names.push('created_at', 'updated_at');
  await assert.rejects(migrate(connection, 'test_db'), /User schema auth_version missing/);
});

test('a failed migration is not recorded and releases the advisory lock', async () => {
  const { connection, statements, names, history } = fixture([{ version: '001-users', checksum }]);
  names.push('created_at', 'updated_at');
  const query = connection.query;
  connection.query = async (sql) => {
    if (sql.includes('ADD COLUMN auth_version')) {
      throw new Error('DDL failed');
    }
    return query(sql);
  };
  await assert.rejects(migrate(connection, 'test_db'), /DDL failed/);
  assert.deepEqual(
    history.map(({ version }) => version),
    ['001-users'],
  );
  assert.match(statements.at(-1), /RELEASE_LOCK/);
});
