import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import {
  createPasswordService,
  createTokenService,
  registerShutdownHandlers,
  startHttpServer,
  main,
} from '../src/server.js';

test('HTTP server starts on an ephemeral port and serves requests', async () => {
  const server = await startHttpServer(
    {
      listen: (port, callback) => createServer((_req, res) => res.end('ok')).listen(port, callback),
    },
    0,
  );
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}`);
    assert.equal(await response.text(), 'ok');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('startup failure closes database', async () => {
  let closed = false;
  await assert.rejects(
    main({
      config: {},
      database: {
        ready: async () => {
          throw new Error('offline');
        },
        close: async () => {
          closed = true;
        },
      },
    }),
    /offline/,
  );
  assert.equal(closed, true);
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
  const token = tokens.sign(42);
  const claims = tokens.verify(token);
  assert.equal(claims.sub, '42');
  assert.equal(claims.user_id, '42');
  assert.throws(() => tokens.verify('invalid'));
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

function shutdownFixture(t, { closeError, databaseError, idle = false } = {}) {
  const processRef = new EventEmitter();
  processRef.exit = t.mock.fn();
  const closeDatabase = t.mock.fn(async () => {
    if (databaseError) {
      throw databaseError;
    }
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
  });
  t.after(cleanup);
  return { processRef, server, closeDatabase, finish: () => finish(), cleanup };
}

test('graceful shutdown ignores repeated signals and supports listener cleanup', async (t) => {
  const fixture = shutdownFixture(t);
  fixture.processRef.emit('SIGINT');
  fixture.processRef.emit('SIGTERM');
  await fixture.finish();
  assert.equal(fixture.server.close.mock.callCount(), 1);
  assert.equal(fixture.closeDatabase.mock.callCount(), 1);
  assert.equal(fixture.processRef.exitCode, undefined);
  fixture.cleanup();
  assert.equal(fixture.processRef.listenerCount('SIGINT'), 0);
  assert.equal(fixture.processRef.listenerCount('SIGTERM'), 0);
});

test('HTTP shutdown error still closes the database', async (t) => {
  const fixture = shutdownFixture(t, { closeError: new Error('HTTP close failed'), idle: true });
  fixture.processRef.emit('SIGTERM');
  await fixture.finish();
  assert.equal(fixture.server.closeIdleConnections.mock.callCount(), 1);
  assert.equal(fixture.closeDatabase.mock.callCount(), 1);
  assert.equal(fixture.processRef.exitCode, 1);
});

test('database shutdown error marks process as failed', async (t) => {
  const fixture = shutdownFixture(t, { databaseError: new Error('DB close failed') });
  fixture.processRef.emit('SIGINT');
  await fixture.finish();
  assert.equal(fixture.closeDatabase.mock.callCount(), 1);
  assert.equal(fixture.processRef.exitCode, 1);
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
  const processRef = new EventEmitter();
  processRef.exit = t.mock.fn();
  let finish;
  const cleanup = registerShutdownHandlers({
    server: {
      close: (callback) => {
        finish = callback;
      },
    },
    database: { close: async () => {} },
    processRef,
    timeoutMs: 10,
  });
  t.after(cleanup);
  processRef.emit('SIGINT');
  expire();
  assert.equal(processRef.exit.mock.callCount(), 1);
  assert.deepEqual(processRef.exit.mock.calls[0].arguments, [1]);
  await finish();
  assert.equal(clear.mock.callCount(), 1);
});

test('main starts a real HTTP server with injected database and shutdown registration', async () => {
  const database = { ready: async () => {}, query: async () => [], close: async () => {} };
  let registered;
  const server = await main({
    config: {
      port: 0,
      bcryptRounds: 4,
      jwt: { secret: 'test-only-secret-material'.repeat(2), algorithm: 'HS256', expiresIn: '1h' },
      corsOrigins: [],
      enableDocs: false,
      requestLimit: 100,
    },
    database,
    registerShutdown: (args) => {
      registered = args;
    },
  });
  try {
    assert.equal(registered.server, server);
    assert.equal(registered.database, database);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('startup preserves the original failure when database cleanup also fails', async () => {
  await assert.rejects(
    main({
      config: {},
      database: {
        ready: async () => {
          throw new Error('startup failure');
        },
        close: async () => {
          throw new Error('cleanup failure');
        },
      },
    }),
    /startup failure/,
  );
});

for (const nodeEnv of ['development', 'production']) {
  test(`entrypoint rejects invalid configuration in ${nodeEnv}`, () => {
    const result = spawnSync(process.execPath, ['src/server.js'], {
      env: {
        ...process.env,
        NODE_ENV: nodeEnv,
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
