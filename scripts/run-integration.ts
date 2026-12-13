import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  composeArgs,
  dockerExecutable,
  integrationEnvironment,
  loadIntegrationConfig,
  requireLocalDocker,
} from './integration-config.ts';

function execute(command: string, args: string[], env: NodeJS.ProcessEnv): string {
  const capture = args.includes('inspect') || args.includes('port');
  return (
    execFileSync(command, args, {
      env,
      encoding: 'utf8',
      stdio: capture ? 'pipe' : 'inherit',
    })?.trim() ?? ''
  );
}

export function runIntegration(mode: string | undefined, caller: NodeJS.ProcessEnv, run = execute) {
  if (mode !== 'test' && mode !== 'coverage' && mode !== 'smoke')
    throw new Error('Invalid integration mode');
  const directory = mkdtempSync(join(tmpdir(), 'mysql-integration-'));
  try {
    const key = join(directory, 'mysql-public-key.pem');
    const env = integrationEnvironment(caller, key);
    const compose = composeArgs(env.COMPOSE_PROJECT_NAME);
    const executable = dockerExecutable();
    const inspect = (args: string[]) => run(executable, args, env);
    requireLocalDocker(env, inspect);
    const docker = (...args: string[]) => run(executable, [...compose, ...args], env);
    const node = (...args: string[]) => run(process.execPath, args, env);
    console.log('Disposable Compose project:', env.COMPOSE_PROJECT_NAME);
    try {
      docker('up', '-d', '--wait', '--wait-timeout', '120', 'mysql', 'redis');
      docker('cp', 'mysql:/var/lib/mysql/public_key.pem', key);
      const config = loadIntegrationConfig(env, inspect);
      if (env.CI === 'true' && mode !== 'smoke') node('scripts/check-schema-upgrade.ts');
      run(process.execPath, ['scripts/migrate.ts'], {
        ...env,
        DB_PORT: String(config.db.port),
        REDIS_URL: config.redisUrl,
      });
      if (mode === 'smoke') {
        run(process.execPath, ['scripts/smoke-container.ts'], {
          ...env,
          SMOKE_IMAGE: caller.SMOKE_IMAGE,
        });
      } else {
        const coverage =
          mode === 'coverage'
            ? [
                '--experimental-test-coverage',
                '--test-coverage-include=src/**/*.ts',
                'test/*.test.ts',
              ]
            : [];
        // The refresh suite temporarily promotes a user while the admin suite needs an empty admin set.
        node('--test', '--test-concurrency=1', ...coverage, 'integration/*.test.ts');
      }
    } finally {
      docker('down', '--volumes');
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runIntegration(process.argv[2], process.env);
}
