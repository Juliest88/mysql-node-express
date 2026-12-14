import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import express from 'express';
import request from 'supertest';

import { createRedis } from '../src/shared/infrastructure/redis.ts';
import { createRateLimiter } from '../src/shared/middleware/rate-limit/rate-limit.ts';
import { createApp } from '../test/helpers/create-app.ts';

const REQUEST_DEADLINE_MS = 2_000;
const OUTAGE_MS = 5_000;
const RECOVERY_TIMEOUT_MS = 10_000;
const RECOVERY_POLL_MS = 100;

function requireRedisUrl() {
  const url = process.env.REDIS_URL;
  assert.ok(url, 'Set REDIS_URL and start Redis before integration tests');
  return url;
}

function buildLimitedApp(redis: ReturnType<typeof createRedis>, prefix: string) {
  const app = express();
  app.use(createRateLimiter({ limit: 2, skip: () => false, prefix, redis, windowMs: 10_000 }));
  app.get('/', (_req, res) => res.sendStatus(200));
  return app;
}

test('Redis shares rate limits across independent API instances and isolates prefixes', async () => {
  const url = requireRedisUrl();
  const first = createRedis({ url, logger: console });
  const second = createRedis({ url, logger: console });
  const prefix = `integration:${randomUUID()}:`;

  try {
    await Promise.all([first.connect(), second.connect()]);
    assert.equal(await first.ready(), 'PONG');

    const app1 = buildLimitedApp(first, prefix);
    const app2 = buildLimitedApp(second, prefix);
    await request(app1).get('/').expect(200);
    await request(app2).get('/').expect(200);
    await request(app1).get('/').expect(429);

    const isolatedApp = buildLimitedApp(second, `${prefix}other:`);
    await request(isolatedApp).get('/').expect(200);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

test('login account quota is shared across API instances and caller IPs', async () => {
  const url = requireRedisUrl();
  const logger = { error() {}, info() {}, warn() {} };
  const first = createRedis({ url, logger });
  const second = createRedis({ url, logger });
  const loginAccountKeySecret = randomUUID();
  const email = `${randomUUID()}@example.com`;
  const unused = async (): Promise<never> => assert.fail('Unexpected user dependency call');
  const dummyCompare = async () => false;
  const randomNetwork = [...randomBytes(3)].join('.');
  const buildApp = (redis: ReturnType<typeof createRedis>) =>
    request(
      createApp({
        repository: {
          list: unused,
          findById: unused,
          findByUsername: unused,
          findAuthUser: unused,
          findCredentials: async () => null,
          findPasswordById: unused,
          replacePassword: unused,
          create: unused,
          update: unused,
          delete: unused,
        },
        passwords: { compare: dummyCompare, hash: unused },
        tokens: { sign: unused, verify: unused },
        logger,
        trustProxy: ['loopback'],
        loginAccountKeySecret,
        redis,
      }),
    );
  const login = (api: ReturnType<typeof request>, user: string, host: number) =>
    api
      .post('/api/v1/users/login')
      .set('X-Forwarded-For', `${randomNetwork}.${host}`)
      .send({ email: user, password: 'password123' });

  try {
    await Promise.all([first.connect(), second.connect()]);
    const firstApi = buildApp(first);
    const secondApi = buildApp(second);
    for (let host = 1; host <= 4; host++) await login(firstApi, email, host).expect(401);
    await login(secondApi, email.toUpperCase(), 5).expect(401);
    await login(secondApi, email, 6).expect(429);
    await login(secondApi, `other-${email}`, 6).expect(401);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

// Intercept only this test's connection; the shared integration Redis stays up.
async function createRedisProxy(target: URL) {
  const pairs = new Map<Socket, Socket>();
  let online = true;

  const dropConnections = () => {
    for (const downstream of pairs.keys()) downstream.destroy();
  };

  const server = createServer((downstream) => {
    downstream.on('error', () => downstream.destroy());
    if (!online) {
      downstream.destroy();
      return;
    }

    const upstream = connect({
      host: target.hostname.replace(/^\[|\]$/g, ''),
      port: Number(target.port || 6379),
    });
    pairs.set(downstream, upstream);
    upstream.on('error', () => upstream.destroy());
    upstream.once('close', () => downstream.destroy());
    downstream.once('close', () => {
      pairs.delete(downstream);
      upstream.destroy();
    });
    downstream.pipe(upstream).pipe(downstream);
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const url = new URL(target);
  url.hostname = '127.0.0.1';
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  url.port = String(address.port);

  return {
    url: url.href,
    holdReplies() {
      for (const upstream of pairs.values()) upstream.pause();
    },
    goOffline() {
      online = false;
      dropConnections();
    },
    goOnline() {
      online = true;
    },
    close() {
      dropConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const getWithDeadline = (api: ReturnType<typeof request>, path: string) =>
  api.get(path).timeout({ deadline: REQUEST_DEADLINE_MS });

/** Polls readiness until it stops returning 503 or time runs out, then returns the status. */
async function waitForRecovery(api: ReturnType<typeof request>) {
  const deadline = Date.now() + RECOVERY_TIMEOUT_MS;
  let status;

  do {
    ({ status } = await getWithDeadline(api, '/health'));
    if (status !== 503) break;
    await delay(RECOVERY_POLL_MS);
  } while (Date.now() < deadline);

  return status;
}

test(
  'the API bounds Redis reply waits and recovers from a sustained disconnect',
  { timeout: 25_000 },
  async (t) => {
    const target = new URL(requireRedisUrl());
    if (target.protocol !== 'redis:') {
      t.skip('The TCP fault-injection test requires a local non-TLS Redis service');
      return;
    }

    const proxy = await createRedisProxy(target);
    const logger = { error() {}, info() {}, warn() {} };
    const unused = async (): Promise<never> => assert.fail('Unexpected user dependency call');
    const redis = createRedis({ url: proxy.url, logger, commandTimeoutMs: 250 });

    try {
      await redis.connect();
      const api = request(
        createApp({
          repository: {
            list: unused,
            findById: unused,
            findByUsername: unused,
            findAuthUser: unused,
            findCredentials: unused,
            findPasswordById: unused,
            replacePassword: unused,
            create: unused,
            update: unused,
            delete: unused,
          },
          passwords: { compare: unused, hash: unused },
          tokens: { sign: unused, verify: unused },
          logger,
          checkHealth: () => redis.ready(),
          redis,
        }),
      );
      await api.get('/openapi.json').expect(200);
      await api.get('/health').expect(200);

      // TCP stays open, but the client receives no Redis replies.
      proxy.holdReplies();
      await getWithDeadline(api, '/openapi.json').expect(503);
      await delay(300);
      await getWithDeadline(api, '/health').expect(503);

      proxy.goOffline();
      await getWithDeadline(api, '/openapi.json').expect(503);
      await delay(OUTAGE_MS);
      proxy.goOnline();

      // Allow capped reconnect backoff, but do not restart the app or the client.
      assert.equal(
        await waitForRecovery(api),
        200,
        'readiness should recover after Redis becomes reachable',
      );
      await api.get('/openapi.json').expect(200);
    } finally {
      try {
        await redis.close();
      } finally {
        await proxy.close();
      }
    }
  },
);
