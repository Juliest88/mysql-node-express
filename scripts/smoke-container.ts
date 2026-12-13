import assert from 'node:assert/strict';
import type { ExecFileSyncOptions } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  composeArgs,
  dockerEnvironment,
  dockerExecutable,
  loadIntegrationConfig,
} from './integration-config.ts';

const IMAGE = process.env.SMOKE_IMAGE ?? 'mysql-node-express:local';
const PORT = 3331;
const REQUIRED_DB_ENV = ['DB_USER', 'DB_PASSWORD', 'DB_DATABASE'] as const;
const DB_KEY = '/tmp/mysql-public-key.pem';

interface JsonRequestOptions {
  method?: 'GET' | 'POST' | 'PATCH';
  body?: Record<string, unknown>;
  token?: string;
}

interface HealthResponse {
  status?: unknown;
}

interface RegistrationResponse {
  message?: unknown;
}

interface SessionResponse {
  token?: unknown;
  refresh_token?: unknown;
}

interface WhoAmIResponse {
  id?: unknown;
  email?: unknown;
  first_name?: unknown;
}

function docker(args: string[], options: Pick<ExecFileSyncOptions, 'stdio' | 'env'> = {}): string {
  return execFileSync(dockerExecutable(), args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
    ...options,
    env: dockerEnvironment(options.env ?? process.env),
  }).trim();
}

function serviceNetworks(service: string): string[] {
  const id = docker([...composeArgs(process.env.COMPOSE_PROJECT_NAME), 'ps', '-q', service]);
  assert.ok(id, `Start the disposable Compose ${service} service first`);
  return Object.keys(dockerInspectNetworks(id));
}

function dockerInspectNetworks(id: string): Record<string, unknown> {
  return JSON.parse(
    docker(['inspect', '--format', '{{json .NetworkSettings.Networks}}', id]),
  ) as Record<string, unknown>;
}

function runtimeArgs(name: string, keyPath: string, network: string): string[] {
  return [
    'run',
    '--detach',
    '--name',
    name,
    '--pull',
    'never',
    '--network',
    network,
    '--publish',
    `127.0.0.1::${PORT}`,
    '--mount',
    `type=bind,source=${keyPath},target=${DB_KEY},readonly`,
    '--env',
    // The disposable Compose services do not use production TLS.
    'NODE_ENV=test',
    '--env',
    `PORT=${PORT}`,
    '--env',
    'DB_HOST=mysql',
    '--env',
    'DB_PORT=3306',
    '--env',
    `DB_SERVER_PUBLIC_KEY=${DB_KEY}`,
    '--env',
    'REDIS_URL=redis://redis:6379',
    ...REQUIRED_DB_ENV.flatMap((key) => ['--env', key]),
    '--env',
    'SECRET_JWT',
    '--env',
    'LOGIN_RATE_LIMIT_HMAC_SECRET',
    IMAGE,
  ];
}

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, {
        redirect: 'error',
        signal: AbortSignal.timeout(1_000),
      });
      const payload = (await response.json()) as HealthResponse;
      if (response.status === 200 && payload.status === 'ok') {
        return;
      }
      await response.body?.cancel();
    } catch {
      // The runtime and its dependencies are still starting.
    }
    await delay(250);
  }
  throw new Error('The built image did not become ready on /health within 30 seconds');
}

async function httpRequest(
  baseUrl: string,
  path: string,
  expectedStatus: number,
  { body, token, method = body === undefined ? 'GET' : 'POST' }: JsonRequestOptions = {},
): Promise<Response> {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, expectedStatus, `${path}: unexpected HTTP status`);
  return response;
}

async function jsonRequest<T>(
  baseUrl: string,
  path: string,
  expectedStatus: number,
  options?: JsonRequestOptions,
): Promise<T> {
  const response = await httpRequest(baseUrl, path, expectedStatus, options);
  return (await response.json()) as T;
}

async function smokeSelfService(
  baseUrl: string,
  credentials: { email: string; password: string },
  token: string,
  refreshToken: string,
): Promise<string> {
  const profile = await jsonRequest<WhoAmIResponse>(baseUrl, '/api/v1/users/me', 200, {
    method: 'PATCH',
    token,
    body: { first_name: 'Updated' },
  });
  assert.equal(profile.first_name, 'Updated');
  assert.equal(profile.email, credentials.email);

  const replacement = `Updated1!${randomBytes(12).toString('hex')}`;
  await httpRequest(baseUrl, '/api/v1/users/me/password', 204, {
    method: 'PATCH',
    token,
    body: {
      current_password: credentials.password,
      password: replacement,
      confirm_password: replacement,
    },
  });
  await httpRequest(baseUrl, '/api/v1/users/whoami', 401, { token });
  await httpRequest(baseUrl, '/api/v1/users/refresh', 401, {
    body: { refresh_token: refreshToken },
  });
  await httpRequest(baseUrl, '/api/v1/users/login', 401, { body: credentials });

  const session = await jsonRequest<SessionResponse>(baseUrl, '/api/v1/users/login', 200, {
    body: { email: credentials.email, password: replacement },
  });
  assert.ok(typeof session.refresh_token === 'string');
  return session.refresh_token;
}

async function smokeAuth(baseUrl: string, suffix: string): Promise<void> {
  const username = `smoke-${suffix}`;
  const email = `${username}@example.com`;
  const password = `Smoke1!${randomBytes(12).toString('hex')}`;
  const registration = {
    username,
    email,
    first_name: 'Container',
    last_name: 'Smoke',
    password,
    confirm_password: password,
  };
  const registered = await jsonRequest<RegistrationResponse>(baseUrl, '/api/v1/users', 202, {
    body: registration,
  });
  assert.deepEqual(registered, { message: 'Registration request accepted' });
  const differentPassword = `${password}X`;
  const duplicate = await jsonRequest<RegistrationResponse>(baseUrl, '/api/v1/users', 202, {
    body: {
      ...registration,
      password: differentPassword,
      confirm_password: differentPassword,
    },
  });
  assert.deepEqual(duplicate, registered);
  const session = await jsonRequest<SessionResponse>(baseUrl, '/api/v1/users/login', 200, {
    body: { email, password },
  });
  assert.ok(
    typeof session.token === 'string' && session.token.length > 0,
    'Login must return a token',
  );
  assert.ok(typeof session.refresh_token === 'string', 'Login must return a refresh token');
  const refreshed = await jsonRequest<SessionResponse>(baseUrl, '/api/v1/users/refresh', 200, {
    body: { refresh_token: session.refresh_token },
  });
  assert.ok(typeof refreshed.token === 'string', 'Refresh must return an access token');
  assert.ok(typeof refreshed.refresh_token === 'string');
  assert.notEqual(refreshed.refresh_token, session.refresh_token);
  const current = await jsonRequest<WhoAmIResponse>(baseUrl, '/api/v1/users/whoami', 200, {
    token: refreshed.token,
  });
  assert.equal(typeof current.id, 'number');
  assert.equal(current.email, email);
  const logoutToken = await smokeSelfService(
    baseUrl,
    { email, password },
    refreshed.token,
    refreshed.refresh_token,
  );
  const logout = await httpRequest(baseUrl, '/api/v1/users/logout', 204, {
    body: { refresh_token: logoutToken },
  });
  assert.equal(logout.headers.get('cache-control'), 'no-store');
  await jsonRequest<unknown>(baseUrl, '/api/v1/users/refresh', 401, {
    body: { refresh_token: logoutToken },
  });
}

async function main(): Promise<void> {
  const config = loadIntegrationConfig();
  const redisNetworks = serviceNetworks('redis');
  const networks = serviceNetworks('mysql').filter((network) => redisNetworks.includes(network));
  const [network] = networks;
  assert.ok(
    networks.length === 1 && network && network === `${process.env.COMPOSE_PROJECT_NAME}_default`,
    'Expected one shared Compose network for MySQL and Redis',
  );

  const suffix = randomBytes(6).toString('hex');
  const name = `mysql-api-smoke-${suffix}`;
  const staging = mkdtempSync(join(tmpdir(), 'mysql-api-smoke-'));
  const keyPath = join(staging, 'mysql-public-key.pem');
  let started = false;
  try {
    assert.ok(process.env.DB_SERVER_PUBLIC_KEY);
    copyFileSync(resolve(process.env.DB_SERVER_PUBLIC_KEY), keyPath);
    chmodSync(keyPath, 0o444);
    docker(runtimeArgs(name, keyPath, network), {
      env: {
        ...process.env,
        DB_USER: config.db.user,
        DB_DATABASE: config.db.database,
        DB_PASSWORD: config.db.password,
        SECRET_JWT: randomBytes(32).toString('hex'),
        LOGIN_RATE_LIMIT_HMAC_SECRET: randomBytes(32).toString('hex'),
      },
    });
    started = true;
    const published = /^127\.0\.0\.1:(\d+)$/.exec(docker(['port', name, `${PORT}/tcp`]));
    assert.ok(published, 'Expected a loopback-only published port');
    const baseUrl = `http://127.0.0.1:${published[1]}`;
    await waitForHealth(baseUrl);
    await smokeAuth(baseUrl, suffix);
    const cleanup = docker([
      'exec',
      name,
      'node',
      'dist/scripts/cleanup-refresh-tokens.js',
      '--max-batches',
      '1',
    ]);
    assert.match(cleanup, /"job":"refresh-token-cleanup"/);
    console.log('Container smoke passed: readiness, auth lifecycle, self-service and cleanup CLI.');
  } catch (error) {
    try {
      console.error(docker(['logs', '--tail', '40', name]));
    } catch {
      // No container logs if Docker failed before startup.
    }
    throw error;
  } finally {
    try {
      docker(['rm', '--force', name]);
    } catch {
      if (started) {
        console.error(`Unable to remove smoke container ${name}`);
        process.exitCode = 1;
      }
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
