import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { test } from 'node:test';

import {
  dockerExecutable,
  integrationEnvironment,
  loadIntegrationConfig,
} from '../scripts/integration-config.ts';
import { runIntegration } from '../scripts/run-integration.ts';

const entries = [
  ...readdirSync('integration')
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => `integration/${name}`),
  'scripts/check-schema-upgrade.ts',
  'scripts/smoke-container.ts',
];

for (const entry of entries) {
  test(`${entry} refuses a direct run before connecting or listening`, () => {
    // Trap actual network boundaries even if an entry point stops using the shared loader.
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `
      import { Socket, Server } from 'node:net';
      Socket.prototype.connect = Server.prototype.listen = () => process.exit(91);
      await import('./${entry}');
    `,
      ],
      {
        encoding: 'utf8',
        timeout: 10000,
        env: {
          PATH: '',
          CI: 'true',
          NODE_ENV: 'test',
          DB_HOST: '127.0.0.1',
          DB_DATABASE: 'test_db',
          DB_USER: 'fixture',
          DB_PASSWORD: 'fixture',
          REDIS_URL: 'redis://127.0.0.1:6379',
          SECRET_JWT: 'a'.repeat(48),
          LOGIN_RATE_LIMIT_HMAC_SECRET: 'b'.repeat(48),
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /INTEGRATION_DISPOSABLE/);
  });
}

const optIn = { INTEGRATION_DISPOSABLE: 'true' };

test('Docker executable locations are fixed by platform with no PATH fallback', () => {
  assert.equal(dockerExecutable('linux'), '/usr/bin/docker');
  assert.equal(
    dockerExecutable('darwin'),
    '/Applications/Docker.app/Contents/Resources/bin/docker',
  );
  assert.throws(() => dockerExecutable('win32'), /Integration requires Docker/);
});

test('disposable Docker commands ignore caller-controlled PATH', () => {
  const hostilePath = '/tmp/untrusted-docker:.:';
  const env = integrationEnvironment({ ...optIn, PATH: hostilePath }, '/tmp/fixture.pem');
  assert.notEqual(env.PATH, hostilePath);
  assert.ok(env.PATH?.split(':').every((directory) => isAbsolute(directory)));
  const commands: string[] = [];
  assert.throws(
    () =>
      runIntegration('test', { ...optIn, PATH: hostilePath }, (command, args, childEnv) => {
        commands.push(command);
        assert.equal(childEnv.PATH, env.PATH);
        if (args.includes('inspect')) return 'unix:///fixture.sock';
        if (args.includes('up')) throw new Error('fixture failure');
        return '';
      }),
    /fixture failure/,
  );
  assert.equal(commands.length, 3);
  assert.ok(commands.every((command) => command === dockerExecutable()));
});

test('direct integration configuration ignores caller-controlled PATH during inspection', () => {
  const env = integrationEnvironment(optIn, '');
  const trustedPath = env.PATH;
  const config = loadIntegrationConfig(
    { ...env, PATH: '/tmp/untrusted-docker' },
    (args, childEnv) => {
      assert.equal(childEnv.PATH, trustedPath);
      return args.includes('inspect')
        ? 'unix:///fixture.sock'
        : args.includes('mysql')
          ? '127.0.0.1:45001'
          : '127.0.0.1:45002';
    },
  );
  assert.equal(config.db.port, 45001);
});

test('unsafe targets never reach provisioning, port discovery or the suite', (t) => {
  const inspect = t.mock.fn(() => '');
  const execute = t.mock.fn(() => '');
  const env = integrationEnvironment(optIn, '/tmp/fixture.pem');
  for (const override of [
    { INTEGRATION_DISPOSABLE: undefined },
    { INTEGRATION_DISPOSABLE: '1' },
    { NODE_ENV: 'production' },
    { NODE_ENV: ' production ' },
    { NODE_ENV: 'staging' },
    { DB_HOST: 'remote.invalid' },
    { DB_DATABASE: 'shared' },
    { DB_PORT: '3306' },
    { DB_USER: 'root' },
    { DB_MIGRATION_USER: 'other' },
    { REDIS_PORT: '6379' },
    { REDIS_URL: 'redis://127.0.0.1:6379' },
    { REDIS_URL: 'redis://remote.invalid:16379' },
    { REDIS_URL: 'redis://127.0.0.1:16379/1' },
    { REDIS_URL: 'redis://user:secret@127.0.0.1:16379' },
    { REDIS_RATE_LIMIT_MODE: 'memory' },
    { DOCKER_HOST: 'tcp://remote.invalid' },
  ]) {
    assert.throws(
      () => runIntegration('test', { ...optIn, CI: 'true', ...override }, execute),
      /Integration/,
    );
    assert.throws(() => loadIntegrationConfig({ ...env, ...override }, inspect), /Integration/);
  }
  assert.equal(inspect.mock.callCount(), 0);
  assert.equal(execute.mock.callCount(), 0);
});

test('CI and local runs require both published ports on the generated project', () => {
  for (const CI of ['true', undefined]) {
    const env = integrationEnvironment({ ...optIn, CI }, '');
    const inspect = (args: string[]) =>
      args.includes('inspect')
        ? 'unix:///fixture.sock'
        : args.includes('mysql')
          ? '127.0.0.1:49330'
          : '127.0.0.1:16379';
    const config = loadIntegrationConfig(env, inspect);
    assert.equal(config.db.port, 49330);
    assert.equal(config.db.database, 'test_db');
    assert.equal(config.redisUrl, 'redis://127.0.0.1:16379');
    assert.throws(
      () => loadIntegrationConfig({ ...env, COMPOSE_PROJECT_NAME: 'development' }, inspect),
      /Integration/,
    );
    for (const invalid of ['mysql', 'redis']) {
      assert.throws(
        () =>
          loadIntegrationConfig(env, (service) =>
            service.includes(invalid) ? '0.0.0.0:1234' : inspect(service),
          ),
        /Integration/,
      );
    }
  }
});

test('partial provisioning tears down only the generated project and propagates failure', () => {
  const projects: string[] = [];
  assert.throws(
    () =>
      runIntegration('test', optIn, (_command, args, env) => {
        if (args.includes('inspect')) return 'unix:///fixture.sock';
        projects.push(env.COMPOSE_PROJECT_NAME ?? '');
        if (args.includes('up')) throw new Error('interrupted');
        assert.ok(args.includes('down') && args.includes('--volumes'));
        return '';
      }),
    /interrupted/,
  );
  assert.equal(projects.length, 2);
  assert.match(projects[0] ?? '', /^integration-[a-f0-9]+$/);
  assert.equal(projects[0], projects[1]);
});

test('coverage, CI upgrade, migration and smoke use only their provisioned targets', () => {
  for (const mode of ['test', 'coverage', 'smoke']) {
    const calls: string[] = [];
    let key = '';
    const caller = {
      ...optIn,
      CI: 'true',
      DB_PASSWORD: 'ambient',
      SECRET_JWT: 'ambient',
      COMPOSE_PROJECT_NAME: 'developer',
    };
    runIntegration(mode, caller, (command, args, env) => {
      assert.notEqual(env.DB_PASSWORD, caller.DB_PASSWORD);
      assert.notEqual(env.SECRET_JWT, caller.SECRET_JWT);
      assert.notEqual(env.COMPOSE_PROJECT_NAME, caller.COMPOSE_PROJECT_NAME);
      if (command === dockerExecutable()) {
        if (args.includes('inspect')) return 'unix:///fixture.sock';
        assert.ok(args.includes(env.COMPOSE_PROJECT_NAME ?? ''));
        if (args.includes('cp')) {
          assert.ok(env.DB_SERVER_PUBLIC_KEY);
          key = env.DB_SERVER_PUBLIC_KEY;
          writeFileSync(key, 'fixture');
        }
        if (args.includes('port'))
          return args.includes('mysql') ? '127.0.0.1:45001' : '127.0.0.1:45002';
        if (args.includes('down')) calls.push('cleanup');
        return '';
      }
      if (args.includes('scripts/migrate.ts')) {
        assert.equal(env.DB_PORT, '45001');
        assert.equal(env.REDIS_URL, 'redis://127.0.0.1:45002');
      }
      if (args.includes('--test')) {
        assert.ok(args.includes('--test-concurrency=1'));
        assert.ok(args.includes('integration/*.test.ts'));
        assert.equal(args.includes('test/*.test.ts'), mode === 'coverage');
        assert.equal(args.includes('--experimental-test-coverage'), mode === 'coverage');
      }
      calls.push(args[0] ?? '');
      return '';
    });
    assert.deepEqual(
      calls,
      mode === 'smoke'
        ? ['scripts/migrate.ts', 'scripts/smoke-container.ts', 'cleanup']
        : ['scripts/check-schema-upgrade.ts', 'scripts/migrate.ts', '--test', 'cleanup'],
    );
    assert.ok(key && !existsSync(key));
  }
});
