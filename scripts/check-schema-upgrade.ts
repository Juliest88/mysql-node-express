import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { loadConfig } from '../src/config/index.ts';
import { main } from '../src/server.ts';
import { createDatabase, DB_SCHEMA_NOT_READY } from '../src/shared/db/index.ts';
import { migrate } from '../src/shared/db/migrate.ts';
import { sql } from '../src/shared/db/sql.ts';
import { runMigrations } from './migrate.ts';

type MigrationConnection = Parameters<typeof migrate>[0];
type MainOptions = NonNullable<Parameters<typeof main>[0]>;
type MainConfig = NonNullable<MainOptions['config']>;

// Keep both migration passes bound to the same settings as the guarded startup check.
const env = { ...process.env };
const config = loadConfig(env);
assert.ok(
  env.CI === 'true' &&
    config.environment !== 'production' &&
    config.db.host === '127.0.0.1' &&
    config.db.database === 'test_db',
  'This check requires the disposable CI MySQL database',
);

const baseline = '001-users.sql';
const memberFixture = 'legacy_member_fixture';
const adminFixture = 'legacy_admin_fixture';
const fixtureTimestamp = '2024-01-02 03:04:05';

async function seedLegacyRoles(connection: MigrationConnection) {
  await connection.execute(
    `INSERT INTO user (username, password, first_name, last_name, email, role, updated_at)
     VALUES (?, ?, 'Role', 'Fixture', ?, 'SuperUser', ?),
            (?, ?, 'Role', 'Fixture', ?, 'Admin', ?)`,
    [
      memberFixture,
      'x'.repeat(60),
      `${memberFixture}@example.test`,
      fixtureTimestamp,
      adminFixture,
      'x'.repeat(60),
      `${adminFixture}@example.test`,
      fixtureTimestamp,
    ],
  );
}

async function verifyRoleUpgrade() {
  const db = createDatabase(config.db);
  try {
    await db.ready();
    const rows = await db.query(
      sql`SELECT username, role, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
       FROM user WHERE username IN (${adminFixture}, ${memberFixture}) ORDER BY username`,
    );
    assert.deepEqual(rows, [
      { username: adminFixture, role: 'Admin', updated_at: fixtureTimestamp },
      { username: memberFixture, role: 'Member', updated_at: fixtureTimestamp },
    ]);
  } finally {
    try {
      await db.query(sql`DELETE FROM user WHERE username IN (${adminFixture}, ${memberFixture})`);
    } finally {
      await db.close();
    }
  }
}

async function assertStartupRejects(schema: string): Promise<void> {
  await assert.rejects(
    async () => {
      const server = await main({
        config: { ...config, port: 0 } as unknown as MainConfig,
        registerShutdown: () => () => {},
      });
      await promisify(server.close.bind(server))();
    },
    { code: DB_SCHEMA_NOT_READY },
    `Startup should refuse ${schema}`,
  );
}

await assertStartupRejects('an empty database');

const directory = await mkdtemp(join(tmpdir(), 'mysql-baseline-'));
try {
  await copyFile(
    new URL(`../src/shared/db/migrations/${baseline}`, import.meta.url),
    join(directory, baseline),
  );
  const migrationDirectory = pathToFileURL(directory + sep);
  await runMigrations({
    env,
    migrateFn: async (connection: MigrationConnection, database: string): Promise<void> => {
      const [tables] = await connection.query(
        `SELECT TABLE_NAME FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME IN ('user', 'refresh_tokens', 'schema_migrations')`,
      );
      assert.deepEqual(tables, [], 'MySQL must not initialize application tables before migration');
      await migrate(connection, database, { migrationDirectory });
      await seedLegacyRoles(connection);
    },
  });
  await assertStartupRejects('a database with only migration 001');
  await runMigrations({ env });
  await verifyRoleUpgrade();
  console.log('Startup refuses an incomplete schema and role migration preserves legacy accounts');
} finally {
  await rm(directory, { recursive: true, force: true });
}
