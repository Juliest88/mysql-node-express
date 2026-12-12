import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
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
  const error = t.mock.fn();
  const redis = createRedis({
    url: 'redis://localhost:6379',
    logger: { error },
    clientFactory(options) {
      assert.equal(options.disableOfflineQueue, true);
      assert.equal(options.socket.reconnectStrategy(2), 200);
      assert.equal(options.socket.reconnectStrategy(5), false);
      return client;
    },
  });
  await redis.connect();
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

test('configured Redis failures do not bypass the rate limiter', async () => {
  const app = express();
  const redis = {
    async sendCommand(args) {
      if (args[0] === 'SCRIPT') return 'fake-sha';
      throw new Error('Redis unavailable');
    },
  };
  app.use(createRateLimiter({ limit: 2, skip: () => false, prefix: 'test:failure:', redis }));
  app.get('/', (_req, res) => res.sendStatus(200));
  app.use((_error, _req, res, _next) => res.sendStatus(503));
  await request(app).get('/').expect(503);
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
