import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { runMigrations } from '../scripts/migrate.ts';
import { migrate } from '../src/shared/db/migrate.ts';

type MigrationConnection = Parameters<typeof migrate>[0];

interface MigrationRecord {
  version: string;
  checksum: string;
}

interface IndexRow {
  Column_name: string | null;
  Key_name: string;
  Non_unique: number | string;
  Seq_in_index: number | string;
  Sub_part: number | string | null;
  Collation: string | null;
  Index_type: string;
  Visible: string;
}

interface InvalidSchemaCase {
  Non_unique?: number;
  Seq_in_index?: number;
  Sub_part?: number | null;
  composite?: boolean;
}

interface FakeConnection {
  query(sql: string, params?: unknown[]): Promise<unknown>;
  execute(sql: string, params?: [string, string]): Promise<unknown>;
}

const TEST_DB = 'test_db';

const readMigrationChecksum = (file: string): string =>
  createHash('sha256')
    .update(readFileSync(new URL(`../src/shared/db/migrations/${file}`, import.meta.url)))
    .digest('hex');

const USERS_MIGRATION_CHECKSUM = readMigrationChecksum('001-users.sql');
const AUTH_VERSION_CHECKSUM = readMigrationChecksum('002-auth-version.sql');
const REFRESH_MIGRATION: MigrationRecord = {
  version: '003-refresh-tokens',
  checksum: readMigrationChecksum('003-refresh-tokens.sql'),
};

const ROLE_MIGRATIONS = [
  '004-expand-user-role',
  '005-backfill-member-role',
  '006-contract-user-role',
].map((version): MigrationRecord => ({
  version,
  checksum: readMigrationChecksum(`${version}.sql`),
}));

const ROLE_INDEX_MIGRATION = {
  version: '007-index-user-role',
  checksum: readMigrationChecksum('007-index-user-role.sql'),
};

const AUDIT_MIGRATION = {
  version: '008-audit-events',
  checksum: readMigrationChecksum('008-audit-events.sql'),
};

const LEGACY_ROLE = {
  type: "enum('Admin','SuperUser')",
  defaultValue: 'SuperUser',
  nullable: 'NO',
};
const EXPANDED_ROLE = { ...LEGACY_ROLE, type: "enum('Admin','SuperUser','Member')" };
const FINAL_ROLE = { ...LEGACY_ROLE, type: "enum('Admin','Member')", defaultValue: 'Member' };

const LEGACY_BASE_COLUMNS = [
  'id',
  'username',
  'password',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
];

const UNIQUE_INDEX_COLUMNS = ['id', 'username', 'email'];

/** Creates an in-memory fake MySQL connection and records executed statements and history. */
function createMigrationFixture(initialHistory: MigrationRecord[] = [], initialRole = LEGACY_ROLE) {
  const history: MigrationRecord[] = [...initialHistory];
  const names: string[] = [...LEGACY_BASE_COLUMNS];
  const statements: string[] = [];
  let roleDefinition = initialRole;
  let legacyPresent = initialRole === LEGACY_ROLE;
  const roleIndex = { columns: [] as string[] };

  function handleRoleStatement(sql: string): unknown {
    if (sql.startsWith("UPDATE user SET role = 'Member'")) legacyPresent = false;
    if (sql.startsWith('SELECT 1 AS present FROM user'))
      return [legacyPresent ? [{ present: 1 }] : []];
    if (sql.includes("ENUM('Admin', 'SuperUser', 'Member')")) roleDefinition = EXPANDED_ROLE;
    if (sql.includes("ENUM('Admin', 'Member')")) roleDefinition = FINAL_ROLE;
    return [[]];
  }

  const connection: FakeConnection = {
    async query(sql: string): Promise<unknown> {
      statements.push(sql);

      if (sql.includes('GET_LOCK')) return [[{ acquired: 1 }]];
      if (sql.includes('@@SESSION.sql_mode')) return [[{ sqlMode: 'STRICT_TRANS_TABLES' }]];
      if (sql.includes("COLUMN_NAME = 'role'")) return [[roleDefinition]];
      if (sql.includes('AS schema_ok')) {
        const count = sql.includes('auth_version definition')
          ? Number(names.includes('auth_version'))
          : sql.includes('refresh columns')
            ? 6
            : sql.includes('audit columns')
              ? 7
              : sql.includes('refresh indexes')
                ? 4
                : sql.includes('audit indexes')
                  ? 3
                  : 1;
        return [Array.from({ length: count }, () => ({ schema_ok: 1 }))];
      }
      if (sql.includes('information_schema.COLUMNS')) return [names.map((name) => ({ name }))];
      if (sql.includes("WHERE Key_name = 'ix_user_role_id'")) {
        return [
          roleIndex.columns.map((column, index) => ({
            Key_name: 'ix_user_role_id',
            Column_name: column,
            Seq_in_index: index + 1,
            Non_unique: 1,
            Sub_part: null,
            Collation: 'A',
            Index_type: 'BTREE',
            Visible: 'YES',
          })),
        ];
      }
      if (sql.includes('ADD INDEX ix_user_role_id')) roleIndex.columns = ['role', 'id'];
      if (sql.includes('SHOW INDEX')) {
        return [
          UNIQUE_INDEX_COLUMNS.map((name): IndexRow => ({
            Column_name: name,
            Key_name: name,
            Non_unique: 0,
            Seq_in_index: 1,
            Sub_part: null,
            Collation: 'A',
            Index_type: 'BTREE',
            Visible: 'YES',
          })),
        ];
      }
      if (sql.startsWith('SELECT version')) return [history];
      if (sql.includes('ADD COLUMN created_at')) names.push('created_at');
      if (sql.includes('ADD COLUMN updated_at')) names.push('updated_at');
      if (sql.includes('ADD COLUMN auth_version')) names.push('auth_version');

      return handleRoleStatement(sql);
    },
    async execute(sql: string, params?: [string, string]): Promise<unknown> {
      if (!sql.startsWith('INSERT INTO schema_migrations')) return connection.query(sql, params);
      statements.push(sql);
      const [version, hash] = params ?? ['', ''];
      history.push({ version, checksum: hash });
      return [[]];
    },
  };

  return {
    connection: connection as unknown as MigrationConnection,
    rawConnection: connection,
    statements,
    history,
    names,
    roleIndex,
  };
}

test('legacy migration adds missing timestamps and is repeatable', async () => {
  const { connection, statements, history } = createMigrationFixture();

  await migrate(connection, TEST_DB);
  await migrate(connection, TEST_DB);

  assert.deepEqual(history, [
    { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
    { version: '002-auth-version', checksum: AUTH_VERSION_CHECKSUM },
    REFRESH_MIGRATION,
    ...ROLE_MIGRATIONS,
    ROLE_INDEX_MIGRATION,
    AUDIT_MIGRATION,
  ]);
  assert.equal(statements.filter((sql) => sql.startsWith('ALTER TABLE')).length, 6);
  assert.equal(statements.filter((sql) => sql.includes('RELEASE_LOCK')).length, 2);
});

test('migration refuses altered checksum and releases lock', async () => {
  const { connection, statements } = createMigrationFixture([
    { version: '001-users', checksum: '0'.repeat(64) },
  ]);

  await assert.rejects(migrate(connection, TEST_DB), /history mismatch/);
  assert.ok(statements.at(-1)?.includes('RELEASE_LOCK'));
  assert.ok(!statements.some((sql) => sql.startsWith('ALTER TABLE')));
});

test('migration rejects invalid locks without modifying the schema', async () => {
  const { connection, rawConnection, statements } = createMigrationFixture();

  await assert.rejects(migrate(connection, 'x'.repeat(65)), /too long/);
  assert.deepEqual(statements, []);

  rawConnection.query = async (sql: string): Promise<unknown> => {
    assert.match(sql, /GET_LOCK/);
    return [[{ acquired: 0 }]];
  };

  await assert.rejects(migrate(connection, TEST_DB), /lock unavailable/);
  assert.deepEqual(statements, []);
});

test('migration rejects missing columns and unsafe unique indexes and releases lock', async () => {
  const invalidSchemas: Array<InvalidSchemaCase | null> = [
    null,
    { Non_unique: 1 },
    { Seq_in_index: 2 },
    { Sub_part: 3 },
    { composite: true },
  ];

  for (const index of invalidSchemas) {
    const { connection, rawConnection, statements } = createMigrationFixture();
    const baseQuery = rawConnection.query.bind(rawConnection);

    rawConnection.query = async (sql: string): Promise<unknown> => {
      const result = (await baseQuery(sql)) as [Array<Record<string, unknown>>];
      if (index === null && sql.includes('information_schema.COLUMNS')) {
        return [result[0].filter(({ name }) => name !== 'email')];
      }
      if (index && sql.includes('SHOW INDEX')) {
        const rows = result[0] as unknown as IndexRow[];
        const [firstIndex] = rows;
        assert.ok(firstIndex, 'expected a fixture index to modify');
        if (index.composite) {
          rows.push({ ...firstIndex, Column_name: 'age', Seq_in_index: 2 });
        } else {
          Object.assign(firstIndex, index);
        }
      }
      return result;
    };

    await assert.rejects(migrate(connection, TEST_DB), /Unsupported legacy schema/);
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('fresh baseline executes SQL and later migrations run in order', async (t: TestContext) => {
  const tempDir = await mkdtemp(join(tmpdir(), 'mysql-migrations-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const baselineSql = await readFile(
    new URL('../src/shared/db/migrations/001-users.sql', import.meta.url),
    'utf8',
  );
  const extraSql = 'SELECT 123';

  await writeFile(join(tempDir, '001-users.sql'), baselineSql);
  await writeFile(join(tempDir, '002-extra.sql'), extraSql);
  await writeFile(join(tempDir, 'ignored.txt'), 'not a migration');

  const { connection, rawConnection, statements, history } = createMigrationFixture();
  const baseQuery = rawConnection.query.bind(rawConnection);
  let isFreshSchema = true;

  rawConnection.query = async (statement: string): Promise<unknown> => {
    const result = await baseQuery(statement);
    if (statement.includes('information_schema.COLUMNS') && isFreshSchema) {
      return [[]];
    }
    if (statement === baselineSql) {
      isFreshSchema = false;
    }
    return result;
  };

  await migrate(connection, TEST_DB, { migrationDirectory: pathToFileURL(`${tempDir}/`) });

  assert.ok(statements.includes(baselineSql));
  assert.ok(statements.includes(extraSql));
  assert.deepEqual(
    history.map(({ version }) => version),
    ['001-users', '002-extra'],
  );
});

test('migration refuses unknown versions and incomplete applied schemas', async () => {
  const invalidHistories: MigrationRecord[][] = [
    [{ version: '999-unknown', checksum: USERS_MIGRATION_CHECKSUM }],
    [
      { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
      { version: '002-unknown', checksum: USERS_MIGRATION_CHECKSUM },
    ],
    [{ version: '001-users', checksum: USERS_MIGRATION_CHECKSUM }],
  ];

  for (const history of invalidHistories) {
    const { connection, statements } = createMigrationFixture(history);

    await assert.rejects(migrate(connection, TEST_DB), /history mismatch|timestamps missing/);
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('migration records a credential version column left by an interrupted prior run', async () => {
  const { connection, statements, names, history } = createMigrationFixture([
    { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
  ]);
  names.push('created_at', 'updated_at', 'auth_version');

  await migrate(connection, TEST_DB);

  assert.ok(!statements.some((sql) => sql.includes('ADD COLUMN auth_version')));
  assert.deepEqual(history.slice(1), [
    { version: '002-auth-version', checksum: AUTH_VERSION_CHECKSUM },
    REFRESH_MIGRATION,
    ...ROLE_MIGRATIONS,
    ROLE_INDEX_MIGRATION,
    AUDIT_MIGRATION,
  ]);
});

test('migration detects a missing recorded credential version column', async () => {
  const { connection, names } = createMigrationFixture([
    { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
    { version: '002-auth-version', checksum: AUTH_VERSION_CHECKSUM },
  ]);
  names.push('created_at', 'updated_at');

  await assert.rejects(migrate(connection, TEST_DB), /User schema auth_version missing/);
});

test('a failed migration is not recorded and releases the advisory lock', async () => {
  const { connection, rawConnection, statements, names, history } = createMigrationFixture([
    { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
  ]);
  names.push('created_at', 'updated_at');
  const baseQuery = rawConnection.query.bind(rawConnection);

  rawConnection.query = async (sql: string): Promise<unknown> => {
    if (sql.includes('ADD COLUMN auth_version')) {
      throw new Error('DDL failed');
    }
    return baseQuery(sql);
  };

  await assert.rejects(migrate(connection, TEST_DB), /DDL failed/);
  assert.deepEqual(
    history.map(({ version }) => version),
    ['001-users'],
  );
  assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
});

const BASELINE_HISTORY = [
  { version: '001-users', checksum: USERS_MIGRATION_CHECKSUM },
  { version: '002-auth-version', checksum: AUTH_VERSION_CHECKSUM },
  REFRESH_MIGRATION,
];

test('migration resumes completed role DDL without replaying it', async () => {
  for (const [initialRole, appliedRoleCount, rerunCount] of [
    [EXPANDED_ROLE, 0, 1],
    [FINAL_ROLE, 2, 0],
  ] as const) {
    const { connection, names, history, statements } = createMigrationFixture(
      [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, appliedRoleCount)],
      initialRole,
    );
    names.push('created_at', 'updated_at', 'auth_version');

    await migrate(connection, TEST_DB);

    assert.equal(statements.filter((sql) => sql.includes('MODIFY COLUMN role')).length, rerunCount);
    assert.equal(statements.filter((sql) => sql.includes('@@SESSION.sql_mode')).length, rerunCount);
    assert.deepEqual(history, [
      ...BASELINE_HISTORY,
      ...ROLE_MIGRATIONS,
      ROLE_INDEX_MIGRATION,
      AUDIT_MIGRATION,
    ]);
  }
});

test('migration refuses to narrow while legacy role rows remain', async () => {
  const { connection, names, rawConnection, statements, history } = createMigrationFixture(
    [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, 2)],
    EXPANDED_ROLE,
  );
  names.push('created_at', 'updated_at', 'auth_version');
  const baseQuery = rawConnection.query.bind(rawConnection);
  rawConnection.query = async (sql) =>
    sql.includes('SELECT 1 AS present FROM user') ? [[{ present: 1 }]] : baseQuery(sql);

  await assert.rejects(migrate(connection, TEST_DB), /Legacy user roles still present/);
  assert.ok(!statements.some((sql) => sql.includes('MODIFY COLUMN role')));
  assert.deepEqual(history, [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, 2)]);
  assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
});

test('migration refuses role contraction without strict SQL mode', async () => {
  for (const session of [[{ sqlMode: 'NO_ENGINE_SUBSTITUTION' }], []]) {
    const { connection, names, rawConnection, history } = createMigrationFixture(
      [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, 2)],
      EXPANDED_ROLE,
    );
    names.push('created_at', 'updated_at', 'auth_version');
    const baseQuery = rawConnection.query.bind(rawConnection);
    rawConnection.query = async (sql) =>
      sql.includes('@@SESSION.sql_mode') ? [session] : baseQuery(sql);

    await assert.rejects(migrate(connection, TEST_DB), /Strict SQL mode required/);
    assert.deepEqual(history, [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, 2)]);
  }
});

test('migration rejects unknown role column definitions and schema drift', async () => {
  const unexpectedRole = { ...LEGACY_ROLE, nullable: 'YES' };
  for (const [applied, message] of [
    [[], /Unsupported user role column definition/],
    [ROLE_MIGRATIONS, /User schema Member role missing/],
  ] as const) {
    const { connection, names } = createMigrationFixture(
      [...BASELINE_HISTORY, ...applied],
      unexpectedRole,
    );
    names.push('created_at', 'updated_at', 'auth_version');
    await assert.rejects(migrate(connection, TEST_DB), message);
  }
});

test('role index migration resumes an already-applied DDL and preserves history', async () => {
  const before = [...BASELINE_HISTORY, ...ROLE_MIGRATIONS];
  const { connection, names, roleIndex, history, statements } = createMigrationFixture(
    before,
    FINAL_ROLE,
  );
  names.push('created_at', 'updated_at', 'auth_version');
  roleIndex.columns = ['role', 'id'];

  await migrate(connection, TEST_DB);

  assert.ok(!statements.some((sql) => sql.includes('ADD INDEX ix_user_role_id')));
  assert.deepEqual(history, [...before, ROLE_INDEX_MIGRATION, AUDIT_MIGRATION]);
});

test('role index migration detects a conflicting index or missing recorded index', async () => {
  const before = [...BASELINE_HISTORY, ...ROLE_MIGRATIONS];
  for (const invalidDefinition of [
    { Column_name: 'age' },
    { Seq_in_index: 2 },
    { Non_unique: 0 },
    { Sub_part: 1 },
    { Collation: 'D' },
    { Index_type: 'HASH' },
    { Visible: 'NO' },
  ]) {
    const { connection, names, roleIndex, history, rawConnection } = createMigrationFixture(
      before,
      FINAL_ROLE,
    );
    names.push('created_at', 'updated_at', 'auth_version');
    roleIndex.columns = ['role', 'id'];
    const baseQuery = rawConnection.query.bind(rawConnection);
    rawConnection.query = async (sql) => {
      const result = await baseQuery(sql);
      if (sql.includes("WHERE Key_name = 'ix_user_role_id'")) {
        const [[first, second]] = result as [[Record<string, unknown>, Record<string, unknown>]];
        return [[{ ...first, ...invalidDefinition }, second]];
      }
      return result;
    };

    await assert.rejects(migrate(connection, TEST_DB), /Unsupported user role index/);
    assert.deepEqual(history, before);
  }

  const applied = [...before, ROLE_INDEX_MIGRATION, AUDIT_MIGRATION];
  const missing = createMigrationFixture(applied, FINAL_ROLE);
  missing.names.push('created_at', 'updated_at', 'auth_version');
  await assert.rejects(migrate(missing.connection, TEST_DB), /role index missing or invalid/);
  assert.deepEqual(missing.history, applied);
});

test('migration refuses a symlink in the migration directory before executing its SQL', async (t) => {
  const tempDir = await mkdtemp(join(tmpdir(), 'mysql-migrations-'));
  t.after(() => rm(tempDir, { recursive: true, force: true }));
  await writeFile(join(tempDir, 'untrusted.txt'), 'SELECT 123');
  await symlink('untrusted.txt', join(tempDir, '001-symlink.sql'));
  const { connection, statements, history } = createMigrationFixture();
  await assert.rejects(
    migrate(connection, TEST_DB, { migrationDirectory: pathToFileURL(`${tempDir}/`) }),
    /Migration must be a regular file/,
  );
  assert.ok(!statements.includes('SELECT 123'));
  assert.equal(history.length, 0);
});

test('migration preserves the primary error and releases the lock once without replay', async () => {
  for (const failWork of [true, false]) {
    for (const failRelease of [true, false]) {
      const { connection, rawConnection } = createMigrationFixture();
      const workError = new Error('work failed');
      const releaseError = new Error('private release details');
      const query = rawConnection.query;
      let releases = 0;
      let starts = 0;
      rawConnection.query = async (statement, params) => {
        if (statement.includes('RELEASE_LOCK')) {
          releases++;
          if (failRelease) throw releaseError;
        }
        if (statement.includes('CREATE TABLE') && statement.includes('schema_migrations')) {
          starts++;
          if (failWork) throw workError;
        }
        return query(statement, params);
      };
      let closed = 0;
      const run = runMigrations({
        env: { DB_HOST: 'fixture.invalid', DB_DATABASE: TEST_DB, DB_USER: 'fixture' },
        connect: async () =>
          Object.assign(connection, {
            async end() {
              closed++;
            },
          }),
      });
      if (failWork || failRelease) {
        await assert.rejects(run, (error) => error === (failWork ? workError : releaseError));
      } else await run;
      assert.equal(closed, 1);
      assert.equal(starts, 1);
      assert.equal(releases, 1);
    }
  }
});

test('migration refuses malformed lock and history metadata before applying migrations', async () => {
  for (const [match, rows] of [
    ['GET_LOCK', {}],
    ['GET_LOCK', [null]],
    ['GET_LOCK', [{ acquired: '1' }]],
    ['GET_LOCK', [{ acquired: 2 }]],
    ['SELECT version', {}],
    ['SELECT version', [null]],
    ['SELECT version', [{ version: 1, checksum: USERS_MIGRATION_CHECKSUM }]],
    ['SELECT version', [{ version: 'not-a-migration', checksum: USERS_MIGRATION_CHECKSUM }]],
    ['SELECT version', [{ version: '001-users', checksum: 123 }]],
    ['SELECT version', [{ version: '001-users', checksum: 'invalid' }]],
  ] as const) {
    const { connection, rawConnection, statements, history } = createMigrationFixture();
    const query = rawConnection.query;
    rawConnection.query = async (statement) =>
      statement.includes(match) ? [rows] : query(statement);

    await assert.rejects(migrate(connection, TEST_DB), /Unexpected database row result/);
    assert.equal(history.length, 0);
    assert.ok(!statements.some((statement) => statement.startsWith('ALTER TABLE')));
    if (match === 'GET_LOCK') assert.deepEqual(statements, []);
    else assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('migration rejects malformed column and index metadata before dependent DDL', async () => {
  const index = {
    Key_name: 'PRIMARY',
    Column_name: 'id',
    Non_unique: 0,
    Seq_in_index: 1,
    Sub_part: null,
    Collation: 'A',
    Index_type: 'BTREE',
    Visible: 'YES',
  };
  const cases: Array<[string, unknown]> = [
    ['information_schema.COLUMNS', {}],
    ['information_schema.COLUMNS', [null]],
    ['information_schema.COLUMNS', [{ name: 1 }]],
    ['information_schema.COLUMNS', [{ name: '' }]],
    ['SHOW INDEX', [null]],
    ['SHOW INDEX', [{ ...index, Key_name: undefined }]],
    ['SHOW INDEX', [{ ...index, Column_name: 1 }]],
    ['SHOW INDEX', [{ ...index, Non_unique: false }]],
    ['SHOW INDEX', [{ ...index, Non_unique: 'invalid' }]],
    ['SHOW INDEX', [{ ...index, Non_unique: 2 }]],
    ['SHOW INDEX', [{ ...index, Seq_in_index: 0 }]],
    ['SHOW INDEX', [{ ...index, Seq_in_index: '9007199254740992' }]],
    ['SHOW INDEX', [{ ...index, Sub_part: undefined }]],
    ['SHOW INDEX', [{ ...index, Sub_part: 0 }]],
    ['SHOW INDEX', [{ ...index, Collation: false }]],
    ['SHOW INDEX', [{ ...index, Index_type: undefined }]],
    ['SHOW INDEX', [{ ...index, Visible: undefined }]],
  ];
  for (const [match, rows] of cases) {
    const { connection, rawConnection, statements, history } = createMigrationFixture();
    const query = rawConnection.query;
    rawConnection.query = async (statement) =>
      statement.includes(match) ? [rows] : query(statement);

    await assert.rejects(migrate(connection, TEST_DB), /Unexpected database row result/, match);
    assert.equal(history.length, 0);
    assert.ok(!statements.some((statement) => statement.startsWith('ALTER TABLE')));
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('migration refuses malformed role metadata before contraction', async () => {
  const before = [...BASELINE_HISTORY, ...ROLE_MIGRATIONS.slice(0, 2)];
  for (const [match, rows] of [
    ["COLUMN_NAME = 'role'", [null]],
    ["COLUMN_NAME = 'role'", [{ ...EXPANDED_ROLE, type: 1 }]],
    ["COLUMN_NAME = 'role'", [{ ...EXPANDED_ROLE, defaultValue: 1 }]],
    ["COLUMN_NAME = 'role'", [{ ...EXPANDED_ROLE, nullable: 1 }]],
    ["COLUMN_NAME = 'role'", [EXPANDED_ROLE, EXPANDED_ROLE]],
    ['SELECT 1 AS present FROM user', [{ present: 0 }]],
    ['@@SESSION.sql_mode', [{ sqlMode: 1 }]],
    [
      '@@SESSION.sql_mode',
      [{ sqlMode: 'STRICT_TRANS_TABLES' }, { sqlMode: 'STRICT_TRANS_TABLES' }],
    ],
  ] as const) {
    const { connection, rawConnection, statements, history, names } = createMigrationFixture(
      before,
      EXPANDED_ROLE,
    );
    names.push('created_at', 'updated_at', 'auth_version');
    const query = rawConnection.query;
    rawConnection.query = async (statement) =>
      statement.includes(match) ? [rows] : query(statement);

    await assert.rejects(
      migrate(connection, TEST_DB),
      /Unexpected database row result|Strict SQL mode required/,
    );
    assert.deepEqual(history, before);
    assert.ok(!statements.some((statement) => statement.includes('MODIFY COLUMN role')));
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('migration accepts integer-string index metadata and unrelated functional indexes', async () => {
  const { connection, rawConnection, history } = createMigrationFixture();
  const query = rawConnection.query;
  rawConnection.query = async (statement) => {
    const result = await query(statement);
    if (!statement.includes('SHOW INDEX')) return result;
    const [rows] = result as [IndexRow[]];
    const converted = rows.map((row) => ({
      ...row,
      Non_unique: String(row.Non_unique),
      Seq_in_index: String(row.Seq_in_index),
    }));
    if (statement === 'SHOW INDEX FROM user') {
      converted.push({
        Key_name: 'ix_expression',
        Column_name: null,
        Non_unique: '0',
        Seq_in_index: '1',
        Sub_part: null,
        Collation: null,
        Index_type: 'BTREE',
        Visible: 'YES',
      });
    }
    return [converted];
  };

  await migrate(connection, TEST_DB);
  assert.equal(history.length, 8);
});

test('migration rejects incomplete schema definitions before recording their migration', async () => {
  for (const [probe, version] of [
    ['auth_version definition', '002-auth-version'],
    ['refresh columns', '003-refresh-tokens'],
    ['refresh engine', '003-refresh-tokens'],
    ['refresh indexes', '003-refresh-tokens'],
    ['refresh cascade', '003-refresh-tokens'],
    ['refresh used check', '003-refresh-tokens'],
    ['audit columns', '008-audit-events'],
    ['audit engine', '008-audit-events'],
    ['audit indexes', '008-audit-events'],
  ] as const) {
    const { connection, rawConnection, history, statements } = createMigrationFixture();
    const query = rawConnection.query;
    rawConnection.query = async (statement) =>
      statement.includes(probe) ? [[]] : query(statement);
    await assert.rejects(migrate(connection, TEST_DB), /Invalid migration schema/);
    assert.ok(!history.some((entry) => entry.version === version));
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('migration verifies recorded schema on rerun without changing history', async () => {
  const { connection, rawConnection, history, statements } = createMigrationFixture();
  await migrate(connection, TEST_DB);
  const original = [...history];
  const query = rawConnection.query;
  for (const probe of ['auth_version definition', 'refresh cascade', 'audit engine']) {
    rawConnection.query = async (statement) =>
      statement.includes(probe) ? [[]] : query(statement);
    await assert.rejects(migrate(connection, TEST_DB), /Invalid migration schema/);
    assert.deepEqual(history, original);
    assert.match(statements.at(-1) ?? '', /RELEASE_LOCK/);
  }
});

test('final schema validation reports failures in a fixed order', async () => {
  const applied = [...BASELINE_HISTORY, ...ROLE_MIGRATIONS, ROLE_INDEX_MIGRATION, AUDIT_MIGRATION];

  // Each case repairs the failure reported by the previous one; later failures remain.
  for (const [hasAuthVersion, brokenDefinitions, role, message] of [
    [false, ['refresh engine', 'audit engine'], EXPANDED_ROLE, /auth_version missing/],
    [true, ['refresh engine', 'audit engine'], EXPANDED_ROLE, /refresh_tokens must use InnoDB/],
    [true, ['audit engine'], EXPANDED_ROLE, /audit_events must use InnoDB/],
    [true, [], EXPANDED_ROLE, /Member role missing/],
    [true, [], FINAL_ROLE, /role index missing or invalid/],
  ] as const) {
    const { connection, rawConnection, names } = createMigrationFixture(applied, role);
    names.push('created_at', 'updated_at', ...(hasAuthVersion ? ['auth_version'] : []));
    const baseQuery = rawConnection.query.bind(rawConnection);
    rawConnection.query = async (sql) =>
      brokenDefinitions.some((marker) => sql.includes(marker)) ? [[]] : baseQuery(sql);

    await assert.rejects(migrate(connection, TEST_DB), message);
  }
});
