import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

const directory = new URL('./migrations/', import.meta.url);
const AUTH_VERSION_MIGRATION = '002-auth-version';
const digest = (value) => createHash('sha256').update(value).digest('hex');

async function columns(connection) {
  const [rows] = await connection.query(
    "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'",
  );
  return new Set(rows.map(({ name }) => name));
}

async function validateBaseline(connection) {
  const names = await columns(connection);
  const required = [
    'id',
    'username',
    'password',
    'first_name',
    'last_name',
    'email',
    'role',
    'age',
  ];
  if (required.some((name) => !names.has(name))) {
    throw new Error('Unsupported legacy schema: required user columns missing');
  }
  const [indexes] = await connection.query('SHOW INDEX FROM user');
  for (const column of ['id', 'username', 'email']) {
    const unique = indexes.some(
      (index) =>
        index.Column_name === column &&
        Number(index.Non_unique) === 0 &&
        Number(index.Seq_in_index) === 1 &&
        (index.Sub_part === null || index.Sub_part === undefined) &&
        indexes.filter((other) => other.Key_name === index.Key_name).length === 1,
    );
    if (!unique)
      throw new Error(`Unsupported legacy schema: missing single-column unique index on ${column}`);
  }
}

async function baseline(connection, sql) {
  const names = await columns(connection);
  if (!names.size) await connection.query(sql);
  await validateBaseline(connection);
  // Known legacy upgrade only; existing records are preserved. Historical timestamps are unknown.
  const current = await columns(connection);
  if (!current.has('created_at')) {
    await connection.query(
      'ALTER TABLE user ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
    );
  }
  if (!current.has('updated_at')) {
    await connection.query(
      'ALTER TABLE user ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
    );
  }
}

async function loadMigrations(migrationDirectory) {
  const files = (await readdir(migrationDirectory))
    .filter((name) => /^\d{3}-[a-z0-9-]+\.sql$/.test(name))
    .sort();

  return Promise.all(
    files.map(async (file) => {
      const sql = await readFile(new URL(file, migrationDirectory), 'utf8');
      return { version: file.slice(0, -4), sql, checksum: digest(sql) };
    }),
  );
}

function validateHistory(history, migrations) {
  for (const [index, row] of history.entries()) {
    const expected = migrations[index];
    if (!expected || expected.version !== row.version || expected.checksum !== row.checksum) {
      throw new Error(`Migration history mismatch: ${row.version}`);
    }
  }
}

async function applyMigration(connection, { version, sql, checksum }) {
  if (version === '001-users') {
    await baseline(connection, sql);
  } else if (
    version !== AUTH_VERSION_MIGRATION ||
    !(await columns(connection)).has('auth_version')
  ) {
    // MySQL DDL can commit before its history entry; skip a completed column addition on retry.
    await connection.query(sql);
  }
  await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
    version,
    checksum,
  ]);
}

async function validateFinalSchema(connection, migrations) {
  await validateBaseline(connection);
  const names = await columns(connection);
  if (!names.has('created_at') || !names.has('updated_at')) {
    throw new Error('User schema timestamps missing');
  }
  if (
    migrations.some(({ version }) => version === AUTH_VERSION_MIGRATION) &&
    !names.has('auth_version')
  ) {
    throw new Error('User schema auth_version missing');
  }
}

export async function migrate(connection, database, { migrationDirectory = directory } = {}) {
  const lock = `schema:${database}`;
  if (lock.length > 64) throw new Error('Database name too long for migration lock');
  const [[{ acquired }]] = await connection.query('SELECT GET_LOCK(?, 30) AS acquired', [lock]);
  if (acquired !== 1) throw new Error('Migration lock unavailable');

  try {
    await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY, checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
    const migrations = await loadMigrations(migrationDirectory);
    const [history] = await connection.query(
      'SELECT version, checksum FROM schema_migrations ORDER BY version',
    );
    validateHistory(history, migrations);
    for (const migration of migrations.slice(history.length)) {
      await applyMigration(connection, migration);
    }
    await validateFinalSchema(connection, migrations);
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lock]);
  }
}
