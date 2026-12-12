import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createRedis } from '../src/infrastructure/redis.js';
import { createRateLimiter } from '../src/middleware/rate-limit.js';
import { main, registerShutdownHandlers } from '../src/server.js';

function fakeRedis() {
  return {
    connect: async () => {},
    ready: async () => 'PONG',
    close: async () => {},
    sendCommand: async (args) => (args[0] === 'SCRIPT' ? 'fake-sha' : [1, 1000]),
  };
}

test('Redis adapter forwards operations, bounds retries and closes open clients', async (t) => {
  const client = Object.assign(new EventEmitter(), {
    isOpen: false,
    connect: t.mock.fn(async () => {}),
    ping: t.mock.fn(async () => 'PONG'),
    sendCommand: t.mock.fn(async () => 'OK'),
    destroy: t.mock.fn(),
  });
  client.withCommandOptions = t.mock.fn(() => client);
  const error = t.mock.fn();
  let reconnect;
  const redis = createRedis({
    url: 'redis://localhost:6379',
    logger: { error },
    clientFactory(options) {
      assert.equal(options.disableOfflineQueue, true);
      reconnect = options.socket.reconnectStrategy;
      assert.equal(reconnect(2), 400);
      assert.equal(reconnect(5), false);
      return client;
    },
  });
  assert.deepEqual(client.withCommandOptions.mock.calls[0].arguments, [
    { timeout: 1_000, rejectInFlight: true },
  ]);
  await redis.connect();
  assert.equal(reconnect(5), 3_200);
  assert.equal(reconnect(10), 5_000);
  assert.equal(await redis.ready(), 'PONG');
  assert.equal(await redis.sendCommand(['PING']), 'OK');
  assert.deepEqual(client.sendCommand.mock.calls[0].arguments, [['PING']]);
  client.emit('error', new Error('private details'));
  assert.deepEqual(error.mock.calls[0].arguments, ['Redis connection error', { name: 'Error' }]);
  await redis.close();
  assert.equal(client.destroy.mock.callCount(), 0);
  client.isOpen = true;
  await redis.close();
  assert.equal(client.destroy.mock.callCount(), 1);
});

test('Redis rate limiter forwards commands with a separate key prefix', async () => {
  const redis = fakeRedis();
  const commands = [];
  const sendCommand = redis.sendCommand;
  redis.sendCommand = async (args) => {
    commands.push(args);
    return sendCommand(args);
  };
  const app = express();
  app.use(createRateLimiter({ limit: 2, skip: () => false, prefix: 'test:login:', redis }));
  app.get('/', (_req, res) => res.sendStatus(200));
  await request(app).get('/').expect(200);
  assert.ok(commands.some((args) => args.some((arg) => arg.startsWith('test:login:'))));
});

test('startup connects Redis, checks readiness and closes both dependencies on failure', async (t) => {
  const redis = fakeRedis();
  redis.connect = t.mock.fn(async () => {});
  redis.ready = t.mock.fn(async () => {
    throw new Error('Redis unavailable');
  });
  redis.close = t.mock.fn(async () => {});
  const database = { ready: async () => {}, close: t.mock.fn(async () => {}) };
  await assert.rejects(
    main({ config: { redisUrl: 'redis://localhost' }, database, redisFactory: () => redis }),
    /Redis unavailable/,
  );
  assert.equal(redis.connect.mock.callCount(), 1);
  assert.equal(redis.ready.mock.callCount(), 1);
  assert.equal(redis.close.mock.callCount(), 1);
  assert.equal(database.close.mock.callCount(), 1);
});

test('shutdown closes Redis even if database cleanup fails', async (t) => {
  const processRef = new EventEmitter();
  const redis = { close: t.mock.fn(async () => {}) };
  let finish;
  const cleanup = registerShutdownHandlers({
    server: {
      close: (callback) => {
        finish = callback;
      },
    },
    database: {
      close: async () => {
        throw new Error('DB failed');
      },
    },
    redis,
    processRef,
  });
  t.after(cleanup);
  processRef.emit('SIGTERM');
  await finish();
  assert.equal(redis.close.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('Redis failures return a sanitized 503 through the real app and recover', async () => {
  let available = true;
  const redis = {
    async sendCommand(args) {
      if (args[0] === 'SCRIPT') return 'fake-sha';
      if (!available) throw new Error('private Redis diagnostics');
      return [1, 1000];
    },
  };
  const app = createApp({
    repository: {},
    passwords: {},
    tokens: {},
    redis,
    logger: { error() {} },
  });
  await request(app).get('/openapi.json').expect(200);
  available = false;
  await request(app).get('/openapi.json').expect(503, {
    type: 'error',
    status: 503,
    message: 'Service unavailable',
  });
  available = true;
  await request(app).get('/openapi.json').expect(200);
});

test('main uses injected Redis for readiness and registers it for shutdown', async (t) => {
  const redis = fakeRedis();
  redis.ready = t.mock.fn(async () => 'PONG');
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
    redis,
    registerShutdown: (args) => {
      registered = args;
    },
  });
  try {
    assert.equal(registered.redis, redis);
    await request(server).get('/health').expect(200);
    assert.equal(redis.ready.mock.callCount(), 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
