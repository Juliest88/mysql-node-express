import { loadConfig } from '../src/config/index.js';
import { createDatabase } from '../src/db/index.js';
const db = createDatabase(loadConfig().db);
try {
  const queries = [
    [
      'cursor pagination',
      'SELECT id, username, first_name, last_name, email, role, age, created_at, updated_at FROM user WHERE id > ? ORDER BY id LIMIT ?',
      [0, 100],
    ],
    [
      'username lookup',
      'SELECT id FROM user WHERE username = ? LIMIT 1',
      ['benchmark_nonexistent'],
    ],
    ['email lookup', 'SELECT id FROM user WHERE email = ? LIMIT 1', ['benchmark@example.invalid']],
  ];
  for (const [name, sql, params] of queries) {
    console.log(name);
    console.table(await db.query(`EXPLAIN ANALYZE ${sql}`, params));
  }
  console.table(await db.query('SHOW INDEX FROM user'));
} finally {
  await db.close();
}
