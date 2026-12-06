import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { migrate } from '../src/db/migrate.js';

const checksum = createHash('sha256')
  .update(readFileSync(new URL('../src/db/migrations/001-users.sql', import.meta.url)))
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
      return [[]];
    },
    async execute(sql, [version, hash]) {
      statements.push(sql);
      history.push({ version, checksum: hash });
    },
  };
  return { connection, statements, history };
}
test('legacy migration adds missing timestamps and is repeatable', async () => {
  const { connection, statements, history } = fixture();
  await migrate(connection, 'test_db');
  await migrate(connection, 'test_db');
  assert.deepEqual(history, [{ version: '001-users', checksum }]);
  assert.equal(statements.filter((sql) => sql.startsWith('ALTER TABLE')).length, 2);
  assert.equal(statements.filter((sql) => sql.includes('RELEASE_LOCK')).length, 2);
});
test('migration refuses altered checksum and releases lock', async () => {
  const { connection, statements } = fixture([{ version: '001-users', checksum: 'incorrect' }]);
  await assert.rejects(migrate(connection, 'test_db'), /history mismatch/);
  assert.ok(statements.at(-1).includes('RELEASE_LOCK'));
  assert.ok(!statements.some((sql) => sql.startsWith('ALTER TABLE')));
});
