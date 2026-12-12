import assert from 'node:assert/strict';
import type { ExecFileSyncOptions } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const IMAGE = process.env.SMOKE_IMAGE ?? 'mysql-node-express:local';
const PORT = 3331;
const REQUIRED_DB_ENV = ['DB_USER', 'DB_PASSWORD', 'DB_DATABASE'];
const DB_KEY = '/tmp/mysql-public-key.pem';

function docker(args: string[], options: Pick<ExecFileSyncOptions, 'stdio' | 'env'> = {}) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20_000,
    ...options,
  }).trim();
}

function serviceNetworks(service) {
  const id = docker(['compose', 'ps', '-q', service]);
  assert.ok(id, `Start the disposable Compose ${service} service first`);
  return Object.keys(dockerInspectNetworks(id));
}

function dockerInspectNetworks(id) {
  return JSON.parse(docker(['inspect', '--format', '{{json .NetworkSettings.Networks}}', id]));
}

function runtimeArgs(name, keyPath, network) {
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
    IMAGE,
  ];
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(1_000) });
      if (response.status === 200 && (await response.json()).status === 'ok') {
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

async function jsonRequest(
  baseUrl: string,
  path: string,
  expectedStatus: number,
  { body, token }: { body?: Record<string, unknown>; token?: string } = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, expectedStatus, `${path}: unexpected HTTP status`);
  return response.json();
}

async function smokeAuth(baseUrl, suffix) {
  const username = `smoke-${suffix}`;
  const email = `${username}@example.com`;
  const password = `Smoke1!${randomBytes(12).toString('hex')}`;
  const registered = await jsonRequest(baseUrl, '/api/v1/users', 201, {
    body: {
      username,
      email,
      first_name: 'Container',
      last_name: 'Smoke',
      password,
      confirm_password: password,
    },
  });
  assert.equal(registered.email, email);
  const session = await jsonRequest(baseUrl, '/api/v1/users/login', 200, {
    body: { email, password },
  });
  assert.ok(
    typeof session.token === 'string' && session.token.length > 0,
    'Login must return a token',
  );
  assert.ok(typeof session.refresh_token === 'string', 'Login must return a refresh token');
  const refreshed = await jsonRequest(baseUrl, '/api/v1/users/refresh', 200, {
    body: { refresh_token: session.refresh_token },
  });
  assert.ok(typeof refreshed.token === 'string', 'Refresh must return an access token');
  assert.notEqual(refreshed.refresh_token, session.refresh_token);
  const current = await jsonRequest(baseUrl, '/api/v1/users/whoami', 200, {
    token: refreshed.token,
  });
  assert.equal(current.id, registered.id);
  assert.equal(current.email, email);
}

async function main() {
  for (const key of REQUIRED_DB_ENV) {
    assert.ok(process.env[key], `Set ${key} for the disposable Compose stack`);
  }
  const redisNetworks = serviceNetworks('redis');
  const networks = serviceNetworks('mysql').filter((network) => redisNetworks.includes(network));
  assert.equal(networks.length, 1, 'Expected one shared Compose network for MySQL and Redis');

  const suffix = randomBytes(6).toString('hex');
  const name = `mysql-api-smoke-${suffix}`;
  const staging = mkdtempSync(join(tmpdir(), 'mysql-api-smoke-'));
  const keyPath = join(staging, 'mysql-public-key.pem');
  let started = false;
  try {
    copyFileSync(resolve('certs/mysql-public-key.pem'), keyPath);
    chmodSync(keyPath, 0o444);
    docker(runtimeArgs(name, keyPath, networks[0]), {
      env: { ...process.env, SECRET_JWT: randomBytes(32).toString('hex') },
    });
    started = true;
    const published = /^127\.0\.0\.1:(\d+)$/.exec(docker(['port', name, `${PORT}/tcp`]));
    assert.ok(published, 'Expected a loopback-only published port');
    const baseUrl = `http://127.0.0.1:${published[1]}`;
    await waitForHealth(baseUrl);
    await smokeAuth(baseUrl, suffix);
    console.log(
      'Container smoke passed: readiness, registration, login, refresh and authenticated whoami.',
    );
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

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
