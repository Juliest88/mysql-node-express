import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import express from 'express';
import request from 'supertest';

import { createApp } from '../src/app.js';
import { createRedis } from '../src/infrastructure/redis.js';
import { createRateLimiter } from '../src/middleware/rate-limit.js';

function buildApp(redis, prefix) {
  const app = express();
  app.use(createRateLimiter({ limit: 2, skip: () => false, prefix, redis, windowMs: 10_000 }));
  app.get('/', (_req, res) => res.sendStatus(200));
  return app;
}

test('Redis shares rate limits across independent API instances and isolates prefixes', async () => {
  const url = process.env.REDIS_URL;
  assert.ok(url, 'Set REDIS_URL and start Redis before integration tests');
  const first = createRedis({ url, logger: console });
  const second = createRedis({ url, logger: console });
  const prefix = `integration:${randomUUID()}:`;
  try {
    await Promise.all([first.connect(), second.connect()]);
    assert.equal(await first.ready(), 'PONG');
    const app1 = buildApp(first, prefix);
    const app2 = buildApp(second, prefix);
    await request(app1).get('/').expect(200);
    await request(app2).get('/').expect(200);
    await request(app1).get('/').expect(429);
    await request(buildApp(second, `${prefix}other:`))
      .get('/')
      .expect(200);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

// Intercept only this test's connection; the shared integration Redis stays up.
async function createRedisProxy(target) {
  const pairs = new Map();
  let online = true;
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
  url.port = String(server.address().port);

  return {
    url: url.href,
    holdReplies() {
      for (const upstream of pairs.values()) upstream.pause();
    },
    setOnline(value) {
      online = value;
      if (!online) for (const downstream of pairs.keys()) downstream.destroy();
    },
    close() {
      for (const downstream of pairs.keys()) downstream.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

test(
  'the API bounds Redis reply waits and recovers from a sustained disconnect',
  { timeout: 25_000 },
  async (t) => {
    const target = new URL(process.env.REDIS_URL);
    if (target.protocol !== 'redis:') {
      t.skip('The TCP fault-injection test requires a local non-TLS Redis service');
      return;
    }
    const proxy = await createRedisProxy(target);
    const logger = { error() {} };
    const redis = createRedis({ url: proxy.url, logger, commandTimeoutMs: 250 });
    try {
      await redis.connect();
      const app = createApp({
        repository: {},
        passwords: {},
        tokens: {},
        logger,
        checkHealth: () => redis.ready(),
        redis,
      });
      const api = request(app);
      await api.get('/openapi.json').expect(200);
      await api.get('/health').expect(200);

      // TCP stays open, but the client receives no Redis replies.
      proxy.holdReplies();
      await api.get('/openapi.json').timeout({ deadline: 2_000 }).expect(503);
      await api.get('/health').timeout({ deadline: 2_000 }).expect(503);

      proxy.setOnline(false);
      await api.get('/openapi.json').timeout({ deadline: 2_000 }).expect(503);
      await delay(5_000);
      proxy.setOnline(true);

      // Allow capped reconnect backoff, but do not restart the app or the client.
      let status = 503;
      const deadline = Date.now() + 10_000;
      while (status === 503 && Date.now() < deadline) {
        status = (await api.get('/health').timeout({ deadline: 2_000 })).status;
        if (status === 503) await delay(100);
      }
      assert.equal(status, 200, 'readiness should recover after Redis becomes reachable');
      await api.get('/openapi.json').expect(200);
    } finally {
      await redis.close();
      await proxy.close();
    }
  },
);
