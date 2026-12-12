import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';

import {
  createPasswordService,
  createTokenService,
  main,
  registerShutdownHandlers,
  startHttpServer,
} from '../src/server.js';
import { startTestServer } from './helpers/start-test-server.js';

const baseUrl = (server) => `http://127.0.0.1:${server.address().port}`;

test('HTTP server starts on an ephemeral port and serves requests', async () => {
  const app = {
    listen: (port, callback) => createServer((_req, res) => res.end('ok')).listen(port, callback),
  };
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
  };
  await assert.rejects(startHttpServer(app, 0), /EADDRINUSE/);
});

/** Runs `main` against a database that is never ready. */
const startOffline = (close) =>
  main({
    config: {},
    database: {
      ready: async () => {
        throw new Error('offline');
      },
      close,
    },
  });

test('startup failure closes database', async (t) => {
  const close = t.mock.fn(async () => {});

  await assert.rejects(startOffline(close), /offline/);
  assert.equal(close.mock.callCount(), 1);
});

test('startup preserves the original failure when database cleanup also fails', async () => {
  const close = async () => {
    throw new Error('cleanup failure');
  };

  await assert.rejects(startOffline(close), /offline/);
});

test('password comparison handles missing hashes without authenticating', async () => {
  const passwords = await createPasswordService(4);
  const hash = await passwords.hash('secret');

  assert.equal(await passwords.compare('secret', hash), true);
  assert.equal(await passwords.compare('wrong', hash), false);
  assert.equal(await passwords.compare('secret', null), false);
});

test('token service signs and verifies the user identity', () => {
  const tokens = createTokenService({
    secret: 'test-only-secret-material'.repeat(2),
    algorithm: 'HS256',
    expiresIn: '1h',
  });
  const claims = tokens.verify(tokens.sign(42, 7));

  assert.equal(claims.av, 7);
  assert.equal(claims.sub, '42');
  assert.equal(claims.user_id, '42');
  assert.throws(() => tokens.verify('invalid'), { name: 'JsonWebTokenError' });
});

/** Registers shutdown handlers on fake process, server, and database objects. */
function shutdownFixture(t, { closeError, databaseError, idle = false, timeoutMs } = {}) {
  const processRef = new EventEmitter();
  processRef.exit = t.mock.fn();

  const closeDatabase = t.mock.fn(async () => {
    if (databaseError) throw databaseError;
  });

  let finish;
  const server = {
    close: t.mock.fn((callback) => {
      finish = () => callback(closeError);
    }),
    ...(idle && { closeIdleConnections: t.mock.fn() }),
  };

  const cleanup = registerShutdownHandlers({
    server,
    database: { close: closeDatabase },
    processRef,
    timeoutMs,
  });
  t.after(cleanup);

  return { processRef, server, closeDatabase, cleanup, finish: () => finish() };
}

test('graceful shutdown ignores repeated signals and supports listener cleanup', async (t) => {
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

test('HTTP shutdown error still closes the database', async (t) => {
  const { processRef, server, closeDatabase, finish } = shutdownFixture(t, {
    closeError: new Error('HTTP close failed'),
    idle: true,
  });

  processRef.emit('SIGTERM');
  await finish();

  assert.equal(server.closeIdleConnections.mock.callCount(), 1);
  assert.equal(closeDatabase.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('database shutdown error marks process as failed', async (t) => {
  const { processRef, closeDatabase, finish } = shutdownFixture(t, {
    databaseError: new Error('DB close failed'),
  });

  processRef.emit('SIGINT');
  await finish();

  assert.equal(closeDatabase.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('shutdown timeout forces exit without waiting in real time', async (t) => {
  // Inject only the timer implementation for this test; retain the real shutdown logic.
  let expire;
  const timer = { unref: () => timer };
  t.mock.method(globalThis, 'setTimeout', (callback, delay) => {
    assert.equal(delay, 10);
    expire = callback;
    return timer;
  });
  const clear = t.mock.method(globalThis, 'clearTimeout', (handle) => {
    assert.equal(handle, timer);
  });

  const { processRef, finish } = shutdownFixture(t, { timeoutMs: 10 });

  processRef.emit('SIGINT');
  expire();
  assert.equal(processRef.exit.mock.callCount(), 1);
  assert.deepEqual(processRef.exit.mock.calls[0].arguments, [1]);

  await finish();
  assert.equal(clear.mock.callCount(), 1);
});

test('main starts a real HTTP server with injected database and shutdown registration', async (t) => {
  const trustProxy = ['192.0.2.5', '2001:db8::/48'];
  const { server, database, registered } = await startTestServer(t, { trustProxy });

  assert.deepEqual(server.listeners('request')[0].get('trust proxy'), trustProxy);
  assert.equal(registered.server, server);
  assert.equal(registered.database, database);

  const response = await fetch(`${baseUrl(server)}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

/** Starts the real entrypoint with required configuration blanked out. */
const runWithInvalidConfig = (nodeEnv) =>
  spawnSync(process.execPath, ['src/server.js'], {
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

for (const nodeEnv of ['development', 'production']) {
  test(`entrypoint rejects invalid configuration in ${nodeEnv}`, () => {
    const result = runWithInvalidConfig(nodeEnv);
    assert.ifError(result.error);
    assert.equal(result.status, 1);

    const output = result.stdout + result.stderr;
    assert.match(output, /Startup failed/);

    if (nodeEnv === 'production') {
      assert.doesNotMatch(output, /DB_TLS_CA is required/);
    } else {
      assert.match(output, /Missing or empty environment variable: DB_HOST/);
    }
  });
}
