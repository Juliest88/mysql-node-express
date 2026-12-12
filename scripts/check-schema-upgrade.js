import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadConfig } from '../src/config/index.js';
import { DB_SCHEMA_NOT_READY } from '../src/db/index.js';
import { migrate } from '../src/db/migrate.js';
import { main } from '../src/server.js';
import { runMigrations } from './migrate.js';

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
    migrateFn: (connection, database) => migrate(connection, database, { migrationDirectory }),
  });
  await assert.rejects(
    async () => {
      const server = await main({
        config: { ...config, port: 0 },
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
