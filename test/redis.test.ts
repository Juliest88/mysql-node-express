import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { TestContext } from 'node:test';
import { test } from 'node:test';

import type { Request, Response } from 'express';
import express from 'express';
import request from 'supertest';

import { main, registerShutdownHandlers } from '../src/server.ts';
import { createRedis } from '../src/shared/infrastructure/redis.ts';
import { createRateLimiter } from '../src/shared/middleware/rate-limit/rate-limit.ts';
import { createDependencyMetrics } from '../src/shared/utils/dependency-metrics.utils.ts';
import { createTestApp } from './helpers/api-fixture.ts';
import { createApp } from './helpers/create-app.ts';
import {
  createFakeDatabase,
  createTestConfig,
  startTestServer,
} from './helpers/start-test-server.ts';

type RedisClientOptions = Parameters<typeof createRedis>[0];
type ClientFactory = NonNullable<RedisClientOptions['clientFactory']>;
type ClientFactoryOptions = Parameters<ClientFactory>[0];
type ShutdownOptions = Parameters<typeof registerShutdownHandlers>[0];
type ShutdownServer = ShutdownOptions['server'];
type ShutdownProcess = ShutdownOptions['processRef'];
type AppOptions = NonNullable<Parameters<typeof createApp>[0]>;

interface FakeRedis {
  connect: () => Promise<void>;
  ready: () => Promise<string>;
  close: () => Promise<void>;
  sendCommand: (args: string[]) => Promise<unknown>;
}

function createFakeRedis(): FakeRedis {
  return {
    connect: async (): Promise<void> => {},
    ready: async (): Promise<string> => 'PONG',
    close: async (): Promise<void> => {},
    sendCommand: async (args: string[]): Promise<unknown> =>
      args[0] === 'SCRIPT' ? 'fake-sha' : [1, 1000],
  };
}

function probeCounter() {
  const counts = new Map<string, number>();
  return (args: string[]) => {
    const key = args[3];
    assert.ok(key);
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return [count, 5000];
  };
}

test('Redis adapter forwards operations, bounds retries and closes open clients', async (t: TestContext) => {
  const increment = probeCounter();
  const sendCommandMock = t.mock.fn(async (args?: string[]): Promise<unknown> =>
    args?.[0] === 'EVALSHA' ? increment(args) : 'OK',
  );
  const withCommandOptionsMock = t.mock.fn((_opts?: unknown) => ({
    ping: async (): Promise<string> => 'PONG',
    sendCommand: sendCommandMock,
  }));

  const client = Object.assign(new EventEmitter(), {
    isOpen: false,
    connect: t.mock.fn(async (): Promise<void> => {}),
    ping: t.mock.fn(async (): Promise<string> => 'PONG'),
    sendCommand: sendCommandMock,
    destroy: t.mock.fn(() => {}),
    withCommandOptions: withCommandOptionsMock,
  });

  const error = t.mock.fn((..._args: unknown[]) => {});
  let reconnect: ((retries: number) => number | boolean) | undefined;
  const redis = createRedis({
    url: 'redis://localhost:6379',
    logger: { error },
    clientFactory(options: ClientFactoryOptions) {
      assert.equal(options.disableOfflineQueue, true);
      reconnect = options.socket?.reconnectStrategy as
        ((retries: number) => number | boolean) | undefined;
      assert.equal(reconnect?.(2), 400);
      assert.equal(reconnect?.(5), false);
      return client;
    },
  });

  assert.deepEqual(withCommandOptionsMock.mock.calls[0]?.arguments, [
    { timeout: 1_000, rejectInFlight: true },
  ]);

  await redis.connect();
  assert.equal(reconnect?.(5), 3_200);
  assert.equal(reconnect?.(10), 5_000);
  assert.equal(await redis.ready(), 'PONG');
  assert.equal(await redis.sendCommand(['PING']), 'OK');
  assert.deepEqual(sendCommandMock.mock.calls.at(-1)?.arguments, [['PING']]);
  const keys = sendCommandMock.mock.calls.flatMap(({ arguments: args }) =>
    args[0]?.[0] === 'EVALSHA' ? [args[0][3]] : [],
  );
  assert.equal(keys.length, 14);
  for (const scope of [
    'global',
    'login',
    'login-account',
    'register',
    'refresh',
    'logout',
    'authenticated',
  ]) {
    assert.equal(keys.filter((key) => key?.startsWith(`ratelimit:${scope}:readiness:`)).length, 2);
  }

  client.emit('error', new Error('private details'));
  assert.deepEqual(error.mock.calls[0]?.arguments, ['Redis connection error', { name: 'Error' }]);

  await redis.close();
  assert.equal(client.destroy.mock.callCount(), 0);

  client.isOpen = true;
  await redis.close();
  assert.equal(client.destroy.mock.callCount(), 1);
});

test('Redis rate limiter forwards commands with a separate key prefix', async () => {
  const redis = createFakeRedis();
  const commands: string[][] = [];
  const baseSendCommand = redis.sendCommand;
  redis.sendCommand = async (args: string[]): Promise<unknown> => {
    commands.push(args);
    return baseSendCommand(args);
  };

  const app = express();
  app.use(
    createRateLimiter({
      limit: 2,
      skip: () => false,
      prefix: 'test:login:',
      redis,
    }),
  );
  app.get('/', (_req: Request, res: Response) => {
    res.sendStatus(200);
  });

  await request(app).get('/').expect(200);
  assert.ok(
    commands.some((args) =>
      args.some((arg) => typeof arg === 'string' && arg.startsWith('test:login:')),
    ),
  );
});

test('startup connects Redis, checks readiness and closes both dependencies on failure', async (t: TestContext) => {
  const baseRedis = createFakeRedis();
  const connect = t.mock.fn(async (): Promise<void> => {});
  const ready = t.mock.fn(async (): Promise<string> => {
    throw new Error('Redis unavailable');
  });
  const closeRedis = t.mock.fn(async (): Promise<void> => {});
  const closeDatabase = t.mock.fn(async (): Promise<void> => {});

  const injectedRedis: FakeRedis = {
    ...baseRedis,
    connect,
    ready,
    close: closeRedis,
  };
  const database = {
    ...createFakeDatabase(),
    ready: async (): Promise<void> => {},
    close: closeDatabase,
  };

  await assert.rejects(
    main({
      config: { ...createTestConfig(), redisUrl: 'redis://localhost' },
      database,
      redisFactory: () => injectedRedis,
    }),
    /Redis unavailable/,
  );

  assert.equal(connect.mock.callCount(), 1);
  assert.equal(ready.mock.callCount(), 1);
  assert.equal(closeRedis.mock.callCount(), 1);
  assert.equal(closeDatabase.mock.callCount(), 1);
});

test('shutdown closes Redis even if database cleanup fails', async (t: TestContext) => {
  const processRef = Object.assign(new EventEmitter(), {
    exitCode: undefined as number | undefined,
  });
  const closeRedis = t.mock.fn(async (): Promise<void> => {});
  let finish: (() => void | Promise<void>) | undefined;
  const cleanup = registerShutdownHandlers({
    server: {
      close: (callback?: () => void | Promise<void>) => {
        finish = callback;
      },
    } as unknown as ShutdownServer,
    database: {
      ...createFakeDatabase(),
      close: async (): Promise<void> => {
        throw new Error('DB failed');
      },
    },
    redis: { ...createFakeRedis(), close: closeRedis },
    processRef: processRef as unknown as ShutdownProcess,
  });
  t.after(cleanup);

  processRef.emit('SIGTERM');
  assert.ok(finish, 'HTTP close callback should be registered');
  await finish();

  assert.equal(closeRedis.mock.callCount(), 1);
  assert.equal(processRef.exitCode, 1);
});

test('Redis failures return a sanitized 503 through the real app and recover', async () => {
  let available = true;
  const redis: FakeRedis = {
    connect: async (): Promise<void> => {},
    ready: async (): Promise<string> => 'PONG',
    close: async (): Promise<void> => {},
    async sendCommand(args: string[]): Promise<unknown> {
      if (args[0] === 'SCRIPT') return 'fake-sha';
      if (!available) throw new Error('private Redis diagnostics');
      return [1, 1000];
    },
  };
  const app = createApp({
    repository: {} as AppOptions['repository'],
    passwords: {} as AppOptions['passwords'],
    tokens: {} as AppOptions['tokens'],
    redis,
    logger: { error() {}, warn() {}, info() {} },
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

test('main uses injected Redis for readiness and registers it for shutdown', async (t: TestContext) => {
  const baseRedis = createFakeRedis();
  const ready = t.mock.fn(async (): Promise<string> => 'PONG');
  const redis: FakeRedis = { ...baseRedis, ready };
  const { server, registered } = await startTestServer(t, {
    redis,
  });

  assert.equal(registered?.redis, redis);
  await request(server).get('/health').expect(200);
  assert.equal(ready.mock.callCount(), 2);
});

test('readiness rejects an authenticated quota ACL failure even when Redis PING succeeds', async () => {
  const increment = probeCounter();
  let allowed = false;
  const client = Object.assign(new EventEmitter(), {
    isOpen: true,
    connect: async () => {},
    destroy: () => {},
    ping: async () => 'PONG',
    sendCommand: async (args: string[]) => {
      if (args[0] === 'SCRIPT') return 'fixture-sha';
      if (args[0] === 'EVALSHA' && args[3]?.startsWith('ratelimit:authenticated:') && !allowed) {
        throw new Error('NOPERM quota namespace denied');
      }
      return increment(args);
    },
    withCommandOptions: (): ReturnType<ReturnType<ClientFactory>['withCommandOptions']> => ({
      ping: client.ping,
      sendCommand: client.sendCommand,
    }),
  });
  const redis = createRedis({
    url: 'redis://localhost:6379',
    logger: { error() {} },
    clientFactory: () => client,
  });
  await assert.rejects(redis.ready(), /NOPERM/);
  allowed = true;
  assert.equal(await redis.ready(), 'PONG');
});

function probeRedis(reply: () => unknown) {
  const increment = probeCounter();
  const client = Object.assign(new EventEmitter(), {
    isOpen: true,
    connect: async () => {},
    destroy: () => {},
    withCommandOptions: () => ({
      ping: async () => 'PONG',
      async sendCommand(args: string[]) {
        if (args[0] === 'SCRIPT') return 'sha';
        return reply() ?? increment(args);
      },
    }),
  });
  return createRedis({
    url: 'redis://fixture.invalid',
    logger: { error() {} },
    clientFactory: () => client,
  });
}

test('Redis readiness rejects stuck or malformed hits and invalid expirations', async () => {
  for (const reply of [
    [1, 5000],
    [2, 5000],
    [1],
    ['1x', 5000],
    [1.5, 5000],
    [1, NaN],
    [1, 0],
    [1, -1],
    [1, 5001],
    {},
  ]) {
    await assert.rejects(probeRedis(() => reply).ready(), /Invalid Redis readiness/);
  }
});

test('invalid Redis counters prevent startup', async () => {
  const redis = probeRedis(() => [1, 5000]);
  await assert.rejects(
    main({
      config: { ...createTestConfig(), redisUrl: 'redis://fixture.invalid' },
      database: createFakeDatabase(),
      redisFactory: () => redis,
    }),
    /Invalid Redis readiness/,
  );
});

test('invalid Redis probes return safe health failures and recover after cache expiry', async () => {
  let stuck = true;
  const redis = probeRedis(() => (stuck ? [1, 5000] : undefined));
  const app = createTestApp(
    {},
    {
      checkHealth: async () => {
        await redis.ready();
      },
    },
  );
  await request(app)
    .get('/health')
    .expect(503, { type: 'error', status: 503, message: 'Service unavailable' });
  stuck = false;
  await request(app).get('/live').expect(200);
  await request(app).get('/health').expect(503);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await request(app).get('/health').expect(200);
});

test('Redis metrics count successful and rejected commands without exposing arguments', async () => {
  const metrics = createDependencyMetrics();
  const failure = new Error('private-redis-error');
  const client = Object.assign(new EventEmitter(), {
    isOpen: false,
    connect: async () => {},
    destroy: () => {},
    withCommandOptions: () => ({
      ping: async () => 'PONG',
      sendCommand: async (args: string[]) => {
        if (args[0] === 'FAIL') throw failure;
        return 'OK';
      },
    }),
  });
  const redis = createRedis({
    url: 'redis://localhost:6379',
    logger: { error() {} },
    clientFactory: () => client,
    metrics,
  });
  assert.equal(await redis.sendCommand(['GET', 'private-redis-key']), 'OK');
  await assert.rejects(redis.sendCommand(['FAIL']), (error) => error === failure);
  const report = metrics.render();
  assert.ok(
    report.includes('dependency_operation_duration_seconds_count{operation="redis_command"} 2'),
  );
  assert.ok(report.includes('dependency_operation_failures_total{operation="redis_command"} 1'));
  assert.doesNotMatch(report, /private-redis/);
});
