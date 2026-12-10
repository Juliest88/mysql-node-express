import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import express from 'express';
import request from 'supertest';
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
