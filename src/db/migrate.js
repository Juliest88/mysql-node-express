import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';

/** @typedef {import('mysql2/promise').PoolConnection | import('mysql2/promise').Connection} DbConnection */
/** @typedef {import('mysql2/promise').QueryValues} QueryValues */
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
const MIGRATION_FILE_PATTERN = /^\d{3}-[a-z0-9-]+\.sql$/;
const LOCK_TIMEOUT_SECONDS = 30;
const MAX_LOCK_NAME_LENGTH = 64;
const AUTH_VERSION_MIGRATION = '002-auth-version';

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
const TIMESTAMP_COLUMNS = Object.freeze({
  created_at: 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP',
  updated_at: 'TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP',
});

/** Migrations that need more than running their SQL file. */
const MIGRATION_HANDLERS =
  /** @type {Record<string, (connection: DbConnection, sql: string) => Promise<void>>} */ ({
    '001-users': applyUsersBaseline,
    [AUTH_VERSION_MIGRATION]: applyAuthVersionMigration,
  });

/** @param {string} value */
const digest = (value) => createHash('sha256').update(value).digest('hex');

/**
 * @template T
 * @param {DbConnection} connection
 * @param {string} sql
 * @param {QueryValues} [params]
 * @returns {Promise<T[]>}
 */
async function queryRows(connection, sql, params) {
  const [rows] = params ? await connection.query(sql, params) : await connection.query(sql);
  return /** @type {T[]} */ (/** @type {unknown} */ (rows));
}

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
  await withMigrationLock(connection, database, async () => {
    await ensureHistoryTable(connection);
    const migrations = await loadMigrations(migrationDirectory);
    const history = await loadHistory(connection);

    validateHistory(history, migrations);

    for (const migration of migrations.slice(history.length)) {
      await applyMigration(connection, migration);
    }

    await validateFinalSchema(connection, migrations);
  });
}

/**
 * @param {DbConnection} connection
 * @param {string} database
 * @param {() => Promise<void>} work
 */
async function withMigrationLock(connection, database, work) {
  const lock = `schema:${database}`;
  if (lock.length > MAX_LOCK_NAME_LENGTH) {
    throw new Error('Database name too long for migration lock');
  }

  /** @type {LockRow[]} */
  const rows = await queryRows(
    connection,
    `SELECT GET_LOCK(?, ${LOCK_TIMEOUT_SECONDS}) AS acquired`,
    [lock],
  );
  if (rows[0]?.acquired !== 1) {
    throw new Error('Migration lock unavailable');
  }

  try {
    await work();
  } finally {
    await connection.query('SELECT RELEASE_LOCK(?)', [lock]);
  }
}

/** @param {DbConnection} connection */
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
    .filter((name) => MIGRATION_FILE_PATTERN.test(name))
    .sort();

  return Promise.all(
    files.map(async (file) => {
      const sql = await readFile(new URL(file, migrationDirectory), 'utf8');
      return { version: file.slice(0, -'.sql'.length), sql, checksum: digest(sql) };
    }),
  );
}

/**
 * @param {DbConnection} connection
 * @returns {Promise<MigrationHistoryRow[]>}
 */
function loadHistory(connection) {
  return queryRows(connection, 'SELECT version, checksum FROM schema_migrations ORDER BY version');
}

/**
 * Requires the applied history to be an unchanged prefix of the migration files.
 *
 * @param {MigrationHistoryRow[]} history
 * @param {Migration[]} migrations
 */
function validateHistory(history, migrations) {
  const mismatch = history.find(
    ({ version, checksum }, index) =>
      migrations[index]?.version !== version || migrations[index].checksum !== checksum,
  );

  if (mismatch) {
    throw new Error(`Migration history mismatch: ${mismatch.version}`);
  }
}

/**
 * @param {DbConnection} connection
 * @param {Migration} migration
 */
async function applyMigration(connection, { version, sql, checksum }) {
  const handler = MIGRATION_HANDLERS[version];
  if (handler) {
    await handler(connection, sql);
  } else {
    await connection.query(sql);
  }

  await connection.execute('INSERT INTO schema_migrations (version, checksum) VALUES (?, ?)', [
    version,
    checksum,
  ]);
}

/**
 * @param {DbConnection} connection
 * @param {string} sql
 */
async function applyUsersBaseline(connection, sql) {
  let columns = await getUserColumns(connection);
  if (!columns.size) {
    await connection.query(sql);
    columns = await getUserColumns(connection);
  }

  await validateUserBaseline(connection, columns);

  for (const [name, definition] of Object.entries(TIMESTAMP_COLUMNS)) {
    if (!columns.has(name)) {
      await connection.query(`ALTER TABLE user ADD COLUMN ${name} ${definition}`);
    }
  }
}

/**
 * @param {DbConnection} connection
 * @param {string} sql
 */
async function applyAuthVersionMigration(connection, sql) {
  // MySQL DDL can commit before its history entry; skip a completed column addition on retry.
  const columns = await getUserColumns(connection);
  if (!columns.has('auth_version')) {
    await connection.query(sql);
  }
}

/**
 * @param {DbConnection} connection
 * @param {Set<string>} columns
 */
async function validateUserBaseline(connection, columns) {
  if (REQUIRED_USER_COLUMNS.some((name) => !columns.has(name))) {
    throw new Error('Unsupported legacy schema: required user columns missing');
  }

  const uniqueColumns = await getSingleUniqueColumns(connection);
  const missing = REQUIRED_UNIQUE_COLUMNS.find((column) => !uniqueColumns.has(column));

  if (missing) {
    throw new Error(`Unsupported legacy schema: missing single-column unique index on ${missing}`);
  }
}

/**
 * Returns the columns covered by a full-length, single-column unique index.
 *
 * @param {DbConnection} connection
 * @returns {Promise<Set<string>>}
 */
async function getSingleUniqueColumns(connection) {
  /** @type {IndexRow[]} */
  const rows = await queryRows(connection, 'SHOW INDEX FROM user');

  /** @type {Map<string, number>} */
  const columnsPerIndex = new Map();
  for (const { Key_name: key } of rows) {
    columnsPerIndex.set(key, (columnsPerIndex.get(key) ?? 0) + 1);
  }

  return new Set(
    rows
      .filter(
        (row) =>
          columnsPerIndex.get(row.Key_name) === 1 &&
          Number(row.Non_unique) === 0 &&
          Number(row.Seq_in_index) === 1 &&
          (row.Sub_part ?? null) === null,
      )
      .map((row) => row.Column_name),
  );
}

/**
 * @param {DbConnection} connection
 * @param {Migration[]} migrations
 */
async function validateFinalSchema(connection, migrations) {
  const columns = await getUserColumns(connection);
  await validateUserBaseline(connection, columns);

  if (Object.keys(TIMESTAMP_COLUMNS).some((name) => !columns.has(name))) {
    throw new Error('User schema timestamps missing');
  }

  const requiresAuthVersion = migrations.some(({ version }) => version === AUTH_VERSION_MIGRATION);
  if (requiresAuthVersion && !columns.has('auth_version')) {
    throw new Error('User schema auth_version missing');
  }
}

/**
 * @param {DbConnection} connection
 * @returns {Promise<Set<string>>}
 */
async function getUserColumns(connection) {
  /** @type {ColumnRow[]} */
  const rows = await queryRows(
    connection,
    "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'",
  );
  return new Set(rows.map(({ name }) => name));
}
