import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

import { runMigrations } from '../scripts/database/migrate.ts';
import { loadConfig, loadDatabaseConfig } from '../src/config/index.ts';

const database = { DB_HOST: 'fixture.invalid', DB_DATABASE: 'test_db', DB_USER: ' runtime ' };
const production = {
  ...database,
  NODE_ENV: ' production ',
  DB_TLS_CA: import.meta.filename,
  DB_MIGRATION_USER: ' migrator ',
  DB_MIGRATION_PASSWORD: ' fixture password ',
};

test('production migrations need only database settings and use the supplied environment', async () => {
  const stopped = new Error('stopped at connection factory');
  for (const NODE_ENV of ['production', ' production ']) {
    await assert.rejects(
      runMigrations({
        env: { ...production, NODE_ENV, DB_MIGRATION_CONNECT_TIMEOUT_MS: '3210', PORT: 'invalid' },
        connect: async (options) => {
          assert.equal(options.user, 'migrator');
          assert.equal(options.password, ' fixture password ');
          assert.equal(options.host, database.DB_HOST);
          assert.equal(options.database, database.DB_DATABASE);
          assert.equal(options.connectTimeout, 3210);
          assert.equal(options.multipleStatements, false);
          assert.ok(options.ssl && typeof options.ssl === 'object');
          assert.equal(options.ssl.rejectUnauthorized, true);
          assert.equal(options.ssl.verifyIdentity, true);
          assert.ok(options.ssl.ca);
          assert.equal('queueLimit' in options, false);
          throw stopped;
        },
      }),
      (error) => error === stopped,
    );
  }
  assert.throws(() => loadDatabaseConfig(production), /DB_PASSWORD/);
  assert.throws(() => loadConfig({ ...production, DB_PASSWORD: 'runtime' }), /SECRET_JWT/);
});

test('invalid production settings reject before any migration connection', async (t) => {
  const connect = t.mock.fn(async (): Promise<never> => {
    throw new Error('unexpected connection');
  });
  const cases: [NodeJS.ProcessEnv, RegExp][] = [
    [{ DB_MIGRATION_USER: undefined, DB_MIGRATION_PASSWORD: undefined }, /DB_MIGRATION_USER/],
    [{ DB_MIGRATION_USER: ' runtime ' }, /must differ/],
    [{ DB_MIGRATION_USER: ' ' }, /DB_MIGRATION_USER/],
    [{ DB_MIGRATION_PASSWORD: undefined }, /DB_MIGRATION_PASSWORD/],
    [{ DB_MIGRATION_PASSWORD: '   ' }, /DB_MIGRATION_PASSWORD/],
    [{ DB_USER: undefined }, /DB_USER/],
    [{ DB_TLS_CA: undefined }, /DB_TLS_CA/],
    [{ DB_TLS_CA: 'missing-fixture-ca.pem' }, /DB_TLS_CA/],
    [{ DB_MIGRATION_CONNECT_TIMEOUT_MS: '0' }, /DB_MIGRATION_CONNECT_TIMEOUT_MS/],
    [{ DB_MIGRATION_LOCK_TIMEOUT_SECONDS: '0' }, /DB_MIGRATION_LOCK_TIMEOUT_SECONDS/],
    [{ NODE_ENV: 'staging' }, /NODE_ENV/],
  ];
  for (const NODE_ENV of ['production', ' production ']) {
    for (const [override, expected] of cases) {
      await assert.rejects(
        runMigrations({
          env: { ...production, NODE_ENV, DB_PASSWORD: 'runtime', ...override },
          connect,
        }),
        expected,
      );
    }
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('development fallback keeps the runtime account and optional RSA key', async () => {
  await assert.rejects(
    runMigrations({
      env: { ...database, DB_SERVER_PUBLIC_KEY: import.meta.filename },
      connect: async (options) => {
        assert.equal(options.user, 'runtime');
        assert.equal(options.password, '');
        assert.ok(options.serverPublicKey);
        throw new Error('development fixture reached');
      },
    }),
    /development fixture reached/,
  );
});

test('development accepts a complete migration pair and rejects partial overrides', async () => {
  const env = { ...database, DB_PASSWORD: 'runtime', DB_MIGRATION_PASSWORD: 'separate' };
  await assert.rejects(
    runMigrations({ env, connect: async () => assert.fail('Unexpected connection') }),
    /DB_MIGRATION_USER/,
  );
  await assert.rejects(
    runMigrations({
      env: { ...env, DB_MIGRATION_USER: 'migrator' },
      connect: async (options) => {
        assert.equal(options.user, 'migrator');
        assert.equal(options.password, 'separate');
        throw new Error('dedicated fixture reached');
      },
    }),
    /dedicated fixture reached/,
  );
});

test('non-production migrations reject nonempty password overrides without a username', async (t) => {
  const connect = t.mock.fn(async (): Promise<never> => {
    throw new Error('unexpected connection');
  });
  for (const NODE_ENV of ['development', 'test']) {
    for (const DB_MIGRATION_USER of [undefined, '', ' ']) {
      for (const DB_MIGRATION_PASSWORD of ['   ', 'separate']) {
        await assert.rejects(
          runMigrations({
            env: { ...database, NODE_ENV, DB_MIGRATION_USER, DB_MIGRATION_PASSWORD },
            connect,
          }),
          /DB_MIGRATION_USER/,
        );
      }
    }
  }
  assert.equal(connect.mock.callCount(), 0);
});

test('non-production migration fallback accepts unset and empty placeholders', () => {
  for (const NODE_ENV of ['development', 'test']) {
    for (const value of [undefined, '']) {
      const { db: config } = loadDatabaseConfig(
        {
          ...database,
          NODE_ENV,
          DB_PASSWORD: ' runtime password ',
          DB_MIGRATION_USER: value,
          DB_MIGRATION_PASSWORD: value,
        },
        { purpose: 'migration' },
      );
      assert.equal(config.user, 'runtime');
      assert.equal(config.password, ' runtime password ');
    }
    assert.throws(
      () =>
        loadDatabaseConfig(
          { ...database, NODE_ENV, DB_MIGRATION_USER: 'migrator', DB_MIGRATION_PASSWORD: '   ' },
          { purpose: 'migration' },
        ),
      /DB_MIGRATION_PASSWORD/,
    );
  }
});

test('migration CLI reports safe configuration diagnostics without connecting', () => {
  const cases: [NodeJS.ProcessEnv, string][] = [
    [{ DB_MIGRATION_PASSWORD: '' }, 'Missing or empty environment variable: DB_MIGRATION_PASSWORD'],
    [
      { DB_MIGRATION_USER: production.DB_USER },
      'DB_MIGRATION_USER must differ from the runtime DB user in production',
    ],
    [{ DB_TLS_CA: 'private-fixture-ca-path.pem' }, 'Unable to read DB_TLS_CA'],
    [
      { DB_MIGRATION_LOCK_TIMEOUT_SECONDS: '0' },
      'DB_MIGRATION_LOCK_TIMEOUT_SECONDS must be an integer between 1 and 3600',
    ],
  ];

  // An attempted connection must fail the test rather than reach a real database.
  const guard = `data:text/javascript,${encodeURIComponent(
    "import { Socket } from 'node:net'; Socket.prototype.connect = () => process.exit(91);",
  )}`;

  for (const [override, message] of cases) {
    const result = spawnSync(process.execPath, ['--import', guard, 'scripts/database/migrate.ts'], {
      encoding: 'utf8',
      timeout: 5000,
      env: { ...production, ...override },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), `Schema migration failed: ${message}`);
  }
});

test('schema upgrade refuses both production spellings before startup', () => {
  for (const NODE_ENV of ['production', ' production ']) {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
      import {Socket,Server} from 'node:net';
      Socket.prototype.connect=Server.prototype.listen=()=>process.exit(91);
      await import('./scripts/database/check-schema-upgrade.ts');
    `,
      ],
      {
        encoding: 'utf8',
        timeout: 5000,
        env: {
          ...production,
          NODE_ENV,
          CI: 'true',
          DB_HOST: '127.0.0.1',
          DB_PASSWORD: 'fixture',
          SECRET_JWT: 'a'.repeat(48),
          LOGIN_RATE_LIMIT_HMAC_SECRET: 'b'.repeat(48),
          REDIS_URL: 'rediss://fixture:fixture@127.0.0.1',
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires the disposable CI MySQL database/);
  }
});
