import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config/index.ts';

const composeFile = fileURLToPath(new URL('../compose.yaml', import.meta.url));

// Compose allocates ephemeral host ports. Only its verified mappings reach the application.
const targets = {
  NODE_ENV: 'test',
  DB_HOST: '127.0.0.1',
  DB_PORT: '0',
  DB_DATABASE: 'test_db',
  DB_USER: 'integration_user',
  REDIS_PORT: '0',
  REDIS_RATE_LIMIT_MODE: 'redis',
} as const;

type Environment = Readonly<NodeJS.ProcessEnv>;
type Service = 'mysql' | 'redis';

const optIn = 'true';

const systemPath = '/usr/bin:/bin:/usr/sbin:/sbin';

// Trust the installed Docker CLI, not a caller-selected executable or search directory.
function dockerInstallation(platform: NodeJS.Platform = process.platform) {
  if (platform === 'darwin') {
    const directory = '/Applications/Docker.app/Contents/Resources/bin';
    return { executable: `${directory}/docker`, path: `${directory}:${systemPath}` };
  }
  if (platform === 'linux') return { executable: '/usr/bin/docker', path: systemPath };
  throw new Error('Integration requires Docker Desktop on macOS or system Docker on Linux');
}

export function dockerExecutable(platform: NodeJS.Platform = process.platform): string {
  return dockerInstallation(platform).executable;
}

export function dockerEnvironment(env: Environment): NodeJS.ProcessEnv {
  return { ...env, PATH: dockerInstallation().path };
}

function requireOptIn(env: Environment) {
  if (env.INTEGRATION_DISPOSABLE !== optIn) {
    throw new Error('Integration requires INTEGRATION_DISPOSABLE=true');
  }
  for (const key of [
    'DB_MIGRATION_USER',
    'DB_MIGRATION_PASSWORD',
    'DB_TLS_CA',
    'REDIS_URL',
    'DOCKER_HOST',
    'DOCKER_CONTEXT',
  ]) {
    if (env[key] !== undefined) throw new Error(`Integration forbids ${key}`);
  }
  for (const [key, value] of Object.entries(targets)) {
    if (env[key] !== undefined && env[key] !== value) throw new Error(`Integration refuses ${key}`);
  }
}

/** Never forward application credentials or Compose overrides from the caller. */
export function integrationEnvironment(env: Environment, keyPath: string) {
  requireOptIn(env);
  return {
    PATH: dockerInstallation().path,
    HOME: env.HOME,
    TMPDIR: env.TMPDIR,
    CI: env.CI,
    INTEGRATION_DISPOSABLE: optIn,
    ...targets,
    COMPOSE_PROJECT_NAME: `integration-${randomBytes(12).toString('hex')}`,
    DB_SERVER_PUBLIC_KEY: keyPath,
    DB_PASSWORD: randomBytes(32).toString('hex'),
    DB_ROOT_PASSWORD: randomBytes(32).toString('hex'),
    SECRET_JWT: randomBytes(48).toString('hex'),
    LOGIN_RATE_LIMIT_HMAC_SECRET: randomBytes(48).toString('hex'),
  };
}

export function composeArgs(project: string | undefined) {
  if (!project || !/^integration-[a-f0-9]{24}$/.test(project)) {
    throw new Error('Integration requires a generated Compose project');
  }
  return ['compose', '--env-file', '/dev/null', '-f', composeFile, '-p', project];
}

type Inspect = (args: string[], env: Environment) => string;

function inspectDocker(args: string[], env: Environment): string {
  return execFileSync(dockerExecutable(), args, {
    env: dockerEnvironment(env),
    encoding: 'utf8',
    timeout: 15000,
  }).trim();
}

export function requireLocalDocker(env: Environment, inspect: Inspect = inspectDocker) {
  const endpoint = inspect(
    ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    dockerEnvironment(env),
  );
  if (!endpoint.startsWith('unix://'))
    throw new Error('Integration requires a local Docker socket');
}

function assignedPort(address: string): string {
  const port = /^127\.0\.0\.1:([1-9]\d{3,4})$/.exec(address)?.[1];
  if (!port || Number(port) > 65535 || ['3306', '6379'].includes(port)) {
    throw new Error('Integration requires a disposable loopback port');
  }
  return port;
}

/** Resolve both targets from this project's live mappings, never from application settings. */
export function loadIntegrationConfig(
  env: Environment = process.env,
  inspect: Inspect = inspectDocker,
) {
  requireOptIn(env);
  const args = composeArgs(env.COMPOSE_PROJECT_NAME);
  for (const key of Object.keys(targets)) {
    if (!env[key]) throw new Error(`Integration requires ${key}`);
  }
  if (!env.DB_PASSWORD) throw new Error('Integration requires a database password');
  requireLocalDocker(env, inspect);
  const port = (service: Service, internal: string) =>
    assignedPort(inspect([...args, 'port', service, internal], dockerEnvironment(env)));
  const mysql = port('mysql', '3306');
  const redis = port('redis', '6379');
  if (mysql === redis) throw new Error('Integration requires distinct service ports');
  const redisUrl = `redis://${targets.DB_HOST}:${redis}`;
  return { ...loadConfig({ ...env, DB_PORT: mysql, REDIS_URL: redisUrl }), redisUrl };
}
