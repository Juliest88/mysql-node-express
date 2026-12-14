import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';
import { test } from 'node:test';
import { promisify } from 'node:util';

import express from 'express';

import {
  createPasswordService,
  createTokenService,
} from '../src/modules/auth/infrastructure/auth.adapters.ts';
import {
  main,
  registerShutdownHandlers,
  startHttpServer,
  startupErrorContext,
} from '../src/server.ts';
import {
  createFakeDatabase,
  createTestConfig,
  startTestServer,
} from './helpers/start-test-server.ts';

type HttpAppArg = Parameters<typeof startHttpServer>[0];
type HttpServerInstance = Awaited<ReturnType<typeof startHttpServer>>;
type MainOptions = NonNullable<Parameters<typeof main>[0]>;
type MainDatabase = MainOptions['database'];
type ShutdownOptions = Parameters<typeof registerShutdownHandlers>[0];
type ShutdownServer = ShutdownOptions['server'];
type ShutdownProcess = ShutdownOptions['processRef'];

interface ShutdownFixtureOptions {
  closeError?: unknown;
  databaseError?: unknown;
  idle?: boolean;
  timeoutMs?: number;
}

const baseUrl = (server: HttpServerInstance): string =>
  `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

test('HTTP server starts on an ephemeral port and serves requests', async () => {
  const app = {
    listen: (port: number, callback?: () => void) =>
      createServer((_req, res) => res.end('ok')).listen(port, callback),
  } as unknown as HttpAppArg;

  const server = await startHttpServer(app, 0);
  try {
    const response = await fetch(baseUrl(server));
    assert.equal(await response.text(), 'ok');
  } finally {
    await promisify(server.close.bind(server))();
  }
});

test('HTTP server rejects when listening fails', async () => {
  const server = new EventEmitter();
  const app = {
    listen: () => {
      queueMicrotask(() => server.emit('error', new Error('EADDRINUSE')));
      return server;
    },
  } as unknown as HttpAppArg;

  await assert.rejects(startHttpServer(app, 0), /EADDRINUSE/);
});

test('Express reports an occupied HTTP port through the listen callback', async () => {
  const occupied = createServer();
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(0, resolve);
  });

  try {
    const address = occupied.address();
    assert.ok(address && typeof address !== 'string');
    await assert.rejects(startHttpServer(express(), address.port), { code: 'EADDRINUSE' });
  } finally {
    await promisify(occupied.close.bind(occupied))();
  }
});

type NonNullDatabase = NonNullable<MainDatabase>;

/** Runs `main` against a database that is never ready. */
const startOffline = (close: NonNullDatabase['close']) =>
  main({
    config: createTestConfig(),
    database: {
      ...createFakeDatabase(),
      ready: async (): Promise<void> => {
        throw new Error('offline');
      },
      close,
    },
  });
test('startup closes the listener when shutdown registration fails', async (t) => {
  const failure = new Error('registration failed');
  const close = t.mock.fn(async (): Promise<void> => {});
  let listener: HttpServerInstance | undefined;
  try {
    await assert.rejects(
      main({
        config: createTestConfig(),
        database: { ...createFakeDatabase(), close },
        registerShutdown({ server }) {
          listener = server;
          throw failure;
        },
      }),
      (error) => error === failure,
    );
    assert.ok(listener);
    assert.equal(listener.listening, false);
    assert.equal(close.mock.callCount(), 1);
  } finally {
    if (listener?.listening) listener.close();
  }
});

test('startup failure closes database', async (t: TestContext) => {
  const close = t.mock.fn(async (): Promise<void> => {});

  await assert.rejects(startOffline(close), /offline/);
  assert.equal(close.mock.callCount(), 1);
});

test('startup preserves the original failure when database cleanup also fails', async () => {
  const close = async (): Promise<void> => {
    throw new Error('cleanup failure');
  };

  await assert.rejects(startOffline(close), /offline/);
});

test('password comparison handles missing hashes without authenticating', async () => {
  const passwords = await createPasswordService(4);
  const hash = await passwords.hash('secret');

  assert.equal(await passwords.compare('secret', hash), true);
  assert.equal(await passwords.compare('wrong', hash), false);
  assert.equal(await passwords.compare('secret', null as unknown as string | undefined), false);
});

test('token service signs and verifies the user identity', async () => {
  const tokens = createTokenService({
    secret: 'test-only-secret-material'.repeat(2),
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const claims = tokens.verify(await tokens.sign(42, 7)) as Record<string, unknown>;

  assert.equal(claims.av, 7);
  assert.equal(claims.sub, '42');
  assert.equal(claims.user_id, '42');
  assert.throws(() => tokens.verify('invalid'), { name: 'JsonWebTokenError' });
});

/** Registers shutdown handlers on fake process, server, and database objects. */
function shutdownFixture(
  t: TestContext,
  { closeError, databaseError, idle = false, timeoutMs }: ShutdownFixtureOptions = {},
) {
  const processRef = Object.assign(new EventEmitter(), {
    exit: t.mock.fn((_code?: number): never => undefined as never),
    exitCode: undefined as number | undefined,
  });

  const closeDatabase = t.mock.fn(async (): Promise<void> => {
    if (databaseError) throw databaseError;
  });

  let finish: (() => void) | undefined;
  const closeIdleConnections = t.mock.fn(() => {});
  const server = {
    close: t.mock.fn((callback?: (err?: unknown) => void) => {
      finish = () => callback?.(closeError);
    }),
    ...(idle ? { closeIdleConnections } : {}),
  };

  const cleanup = registerShutdownHandlers({
    server: server as unknown as ShutdownServer,
    database: { ...createFakeDatabase(), close: closeDatabase },
    processRef: processRef as unknown as ShutdownProcess,
    timeoutMs,
  });
  t.after(cleanup);

  return {
    processRef,
    server,
    closeIdleConnections,
    closeDatabase,
    cleanup,
    finish: async () => finish?.(),
  };
}

test('graceful shutdown ignores repeated signals and supports listener cleanup', async (t: TestContext) => {
  const { processRef, server, closeDatabase, cleanup, finish } = shutdownFixture(t);

  processRef.emit('SIGINT');
  processRef.emit('SIGTERM');
  await finish();

  assert.equal(server.close.mock.callCount(), 1);
  assert.equal(closeDatabase.mock.callCount(), 1);
  assert.equal(processRef.exitCode, undefined);

  cleanup();
  assert.equal(processRef.listenerCount('SIGINT'), 0);
  assert.equal(processRef.listenerCount('SIGTERM'), 0);
});

test('HTTP shutdown error still closes the database', async (t: TestContext) => {
  const { processRef, closeIdleConnections, closeDatabase, finish } = shutdownFixture(t, {
    closeError: new Error('HTTP close failed'),
    idle: true,
  });

  processRef.emit('SIGTERM');
  await finish();

  assert.equal(closeIdleConnections.mock.callCount(), 1);
  assert.equal(closeDatabase.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('database shutdown error marks process as failed', async (t: TestContext) => {
  const { processRef, closeDatabase, finish } = shutdownFixture(t, {
    databaseError: new Error('DB close failed'),
  });

  processRef.emit('SIGINT');
  await finish();

  assert.equal(closeDatabase.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('shutdown timeout forces exit without waiting in real time', async (t: TestContext) => {
  // Inject only the timer implementation for this test; retain the real shutdown logic.
  let expire: (() => void) | undefined;
  const timer = { unref: () => timer } as unknown as ReturnType<typeof setTimeout>;
  t.mock.method(globalThis, 'setTimeout', ((callback: () => void, delay?: number) => {
    assert.equal(delay, 10);
    expire = callback;
    return timer;
  }) as typeof setTimeout);
  const clear = t.mock.method(
    globalThis,
    'clearTimeout',
    (handle?: ReturnType<typeof setTimeout>) => {
      assert.equal(handle, timer);
    },
  );

  const { processRef, finish } = shutdownFixture(t, { timeoutMs: 10 });

  processRef.emit('SIGINT');
  expire?.();
  assert.equal(processRef.exit.mock.callCount(), 1);
  assert.deepEqual(processRef.exit.mock.calls[0]?.arguments, [1]);

  await finish();
  assert.equal(clear.mock.callCount(), 1);
});

test('main starts a real HTTP server with injected database and shutdown registration', async (t: TestContext) => {
  const trustProxy = ['192.0.2.5', '2001:db8::/48'];
  const { server, database, registered } = await startTestServer(t, { trustProxy });

  assert.deepEqual(
    (server.listeners('request')[0] as unknown as { get: (key: string) => unknown }).get(
      'trust proxy',
    ),
    trustProxy,
  );
  const shutdownArgs = registered;
  assert.ok(shutdownArgs);
  assert.equal(shutdownArgs.server, server);
  assert.equal(shutdownArgs.database, database);

  const response = await fetch(`${baseUrl(server)}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

/** Starts the real entrypoint with required configuration blanked out. */
const runWithInvalidConfig = (nodeEnv: string) =>
  spawnSync(process.execPath, ['src/server.ts'], {
    env: {
      ...process.env,
      NODE_ENV: nodeEnv,
      DATABASE_URL: '',
      DB_HOST: '',
      DB_TLS_CA: '',
      DB_SERVER_PUBLIC_KEY: '',
      SECRET_JWT: '',
      PORT: '3331',
      LOG_LEVEL: 'error',
    },
    encoding: 'utf8',
    timeout: 5000,
  });

for (const nodeEnv of ['development', 'production', ' production ', 'invalid']) {
  test(`entrypoint rejects invalid configuration in ${nodeEnv}`, () => {
    const result = runWithInvalidConfig(nodeEnv);
    assert.ifError(result.error);
    assert.equal(result.status, 1);

    const output = result.stdout + result.stderr;
    assert.match(output, /Startup failed/);

    if (nodeEnv !== 'development') {
      assert.doesNotMatch(output, /DB_TLS_CA is required|Invalid NODE_ENV/);
    } else {
      assert.match(output, /Missing or empty environment variable: DB_HOST/);
    }
  });
}

test('startup context recommends migration without exposing production errors', () => {
  const error = Object.assign(new Error('private schema details'), { code: 'DB_SCHEMA_NOT_READY' });
  const production = startupErrorContext(error, 'production');
  assert.equal(production.code, 'DB_SCHEMA_NOT_READY');
  assert.equal(production.action, 'Run make migrate before deploying');
  assert.equal(Object.hasOwn(production, 'message'), false);
  assert.equal(Object.hasOwn(startupErrorContext(error, 'development'), 'message'), false);
});
