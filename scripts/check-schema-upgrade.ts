import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadConfig } from '../src/config/index.ts';
import { DB_SCHEMA_NOT_READY } from '../src/db/index.ts';
import { migrate } from '../src/db/migrate.ts';
import { main } from '../src/server.ts';
import { runMigrations } from './migrate.ts';

type MigrationConnection = Parameters<typeof migrate>[0];
type MainOptions = NonNullable<Parameters<typeof main>[0]>;
type MainConfig = NonNullable<MainOptions['config']>;
type RunMigrationsParams = Parameters<typeof runMigrations>[0];

const config = loadConfig();
assert.ok(
  process.env.CI === 'true' &&
    process.env.NODE_ENV !== 'production' &&
    config.db.host === '127.0.0.1' &&
    config.db.database === 'test_db',
  'This check requires the disposable CI MySQL database',
);

const baseline = '001-users.sql';
const directory = await mkdtemp(join(tmpdir(), 'mysql-baseline-'));
try {
  await copyFile(
    new URL(`../src/db/migrations/${baseline}`, import.meta.url),
    join(directory, baseline),
  );
  const migrationDirectory = pathToFileURL(directory + sep);
  await runMigrations({
    config,
    migrateFn: (connection: MigrationConnection, database: string) =>
      migrate(connection, database, { migrationDirectory }),
  } as RunMigrationsParams);
  await assert.rejects(
    async () => {
      const server = await main({
        config: { ...config, port: 0 } as unknown as MainConfig,
        registerShutdown: () => () => {},
      });
      server.close();
    },
    { code: DB_SCHEMA_NOT_READY },
  );
  console.log('Startup correctly refuses a database with only migration 001');
} finally {
  await rm(directory, { recursive: true, force: true });
}
