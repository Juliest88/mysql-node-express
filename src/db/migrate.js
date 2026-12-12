import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

/** @typedef {import('mysql2/promise').PoolConnection | import('mysql2/promise').Connection} DbConnection */
/** @typedef {{ acquired: number }} LockRow */
/** @typedef {{ version: string, checksum: string }} MigrationHistoryRow */
/** @typedef {{ name: string }} ColumnRow */
/**
 * @typedef {object} IndexRow
 * @property {string} Key_name
 * @property {string} Column_name
 * @property {number} Non_unique
 * @property {number} Seq_in_index
 * @property {number | null | undefined} Sub_part
 */
/**
 * @typedef {object} Migration
 * @property {string} version
 * @property {string} sql
 * @property {string} checksum
 */

const DEFAULT_DIRECTORY = new URL('./migrations/', import.meta.url);
const REQUIRED_USER_COLUMNS = [
  'id',
  'username',
  'password',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
];
const REQUIRED_UNIQUE_COLUMNS = ['id', 'username', 'email'];

const digest = (value) => createHash('sha256').update(value).digest('hex');

/** @type {Record<string, (connection: DbConnection, sql: string) => Promise<void>>} */
const MIGRATION_HANDLERS = {
  '001-users': applyUsersBaseline,
  '002-auth-version': applyAuthVersionMigration,
};

/**
 * Applies pending SQL schema migrations under a database advisory lock.
 *
 * @param {DbConnection} connection
 * @param {string} database
 * @param {{ migrationDirectory?: URL }} [options]
 * @returns {Promise<void>}
 */
export async function migrate(
  connection,
  database,
  { migrationDirectory = DEFAULT_DIRECTORY } = {},
) {
  const lock = `schema:${database}`;
  if (lock.length > 64) {
    throw new Error('Database name too long for migration lock');
  }

  const [lockRows] = /** @type {[LockRow[], unknown]} */ (
    await connection.query('SELECT GET_LOCK(?, 30) AS acquired', [lock])
  );
  if (lockRows[0]?.acquired !== 1) {
    throw new Error('Migration lock unavailable');
  }

  try {
    await ensureHistoryTable(connection);
    const migrations = await loadMigrations(migrationDirectory);
    const history = await loadHistory(connection);

    validateHistory(history, migrations);

    for (const migration of migrations.slice(history.length)) {
      await applyMigration(connection, migration);
    }

    await validateFinalSchema(connection, migrations);
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lock]);
  }
}

/**
 * @param {DbConnection} connection
 */
async function ensureHistoryTable(connection) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(100) PRIMARY KEY,
      checksum CHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

/**
 * @param {URL} migrationDirectory
 * @returns {Promise<Migration[]>}
 */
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

/**
 * @param {DbConnection} connection
 * @returns {Promise<MigrationHistoryRow[]>}
 */
async function loadHistory(connection) {
  const [rows] = /** @type {[MigrationHistoryRow[], unknown]} */ (
    await connection.query('SELECT version, checksum FROM schema_migrations ORDER BY version')
  );
  return rows;
}

/**
 * @param {MigrationHistoryRow[]} history
 * @param {Migration[]} migrations
 */
function validateHistory(history, migrations) {
  for (const [index, row] of history.entries()) {
    const expected = migrations[index];
    const mismatch =
      !expected || expected.version !== row.version || expected.checksum !== row.checksum;

    if (mismatch) {
      throw new Error(`Migration history mismatch: ${row.version}`);
    }
  }
}

/**
 * @param {DbConnection} connection
 * @param {Migration} migration
 */
async function applyMigration(connection, migration) {
  const handler = MIGRATION_HANDLERS[migration.version];
  if (handler) {
    await handler(connection, migration.sql);
  } else {
    await connection.query(migration.sql);
  }

  await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
    migration.version,
    migration.checksum,
  ]);
}

/**
 * @param {DbConnection} connection
 * @param {string} sql
 */
async function applyUsersBaseline(connection, sql) {
  let names = await getUserColumns(connection);
  if (!names.size) {
    await connection.query(sql);
    names = await getUserColumns(connection);
  }

  await validateUserBaseline(connection, names);

  if (!names.has('created_at')) {
    await connection.query(
      'ALTER TABLE user ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
    );
    names.add('created_at');
  }
  if (!names.has('updated_at')) {
    await connection.query(
      'ALTER TABLE user ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
    );
    names.add('updated_at');
  }
}

/**
 * @param {DbConnection} connection
 * @param {string} sql
 */
async function applyAuthVersionMigration(connection, sql) {
  // MySQL DDL can commit before its history entry; skip a completed column addition on retry.
  const names = await getUserColumns(connection);
  if (!names.has('auth_version')) {
    await connection.query(sql);
  }
}

/**
 * @param {DbConnection} connection
 * @param {Set<string>} names
 */
async function validateUserBaseline(connection, names) {
  if (REQUIRED_USER_COLUMNS.some((name) => !names.has(name))) {
    throw new Error('Unsupported legacy schema: required user columns missing');
  }

  const [indexes] = /** @type {[IndexRow[], unknown]} */ (
    await connection.query('SHOW INDEX FROM user')
  );
  /** @type {Map<string, IndexRow[]>} */
  const byKey = new Map();
  for (const idx of indexes) {
    const list = byKey.get(idx.Key_name) ?? [];
    list.push(idx);
    byKey.set(idx.Key_name, list);
  }

  for (const column of REQUIRED_UNIQUE_COLUMNS) {
    const hasSingleUnique = [...byKey.values()].some(
      (entries) =>
        entries.length === 1 &&
        entries[0].Column_name === column &&
        Number(entries[0].Non_unique) === 0 &&
        Number(entries[0].Seq_in_index) === 1 &&
        (entries[0].Sub_part === null || entries[0].Sub_part === undefined),
    );
    if (!hasSingleUnique) {
      throw new Error(`Unsupported legacy schema: missing single-column unique index on ${column}`);
    }
  }
}

/**
 * @param {DbConnection} connection
 * @param {Migration[]} migrations
 */
async function validateFinalSchema(connection, migrations) {
  const names = await getUserColumns(connection);
  await validateUserBaseline(connection, names);

  if (!names.has('created_at') || !names.has('updated_at')) {
    throw new Error('User schema timestamps missing');
  }

  const requiresAuthVersion = migrations.some(({ version }) => version === '002-auth-version');
  if (requiresAuthVersion && !names.has('auth_version')) {
    throw new Error('User schema auth_version missing');
  }
}

/**
 * @param {DbConnection} connection
 * @returns {Promise<Set<string>>}
 */
async function getUserColumns(connection) {
  const [rows] = /** @type {[ColumnRow[], unknown]} */ (
    await connection.query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'",
    )
  );
  return new Set(rows.map(({ name }) => name));
}
