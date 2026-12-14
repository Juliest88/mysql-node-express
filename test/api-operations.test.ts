import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { test } from 'node:test';

import supertest from 'supertest';

import { READINESS_TTL_MS } from '../src/shared/constants/http.constants.ts';
import { createTestApp, USERS_BASE, withBearer } from './helpers/api-fixture.ts';

test('health checks readiness, hides errors and returns 503', async () => {
  await supertest(createTestApp()).get('/health').expect(200, { status: 'ok' });

  const failing = createTestApp(
    {},
    {
      checkHealth: async () => {
        throw new Error('private');
      },
    },
  );
  await supertest(failing).get('/health').expect(503);
});

test('concurrent readiness probes share an in-flight dependency check', async (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const pending = Promise.withResolvers<void>();
  let checks = 0;
  const app = createTestApp(
    {},
    {
      checkHealth: async () => {
        checks++;
        await pending.promise;
      },
    },
  );
  const arrived = Promise.withResolvers<void>();
  let arrivals = 0;
  const listener = (req: IncomingMessage, res: ServerResponse) => {
    // Signal after dispatch through the synchronous middleware to the readiness handler.
    app(req, res);
    if (++arrivals === 2) arrived.resolve();
  };
  const requests = [
    supertest(listener).get('/health').timeout({ deadline: 5000 }).expect(200),
    supertest(listener).get('/health').timeout({ deadline: 5000 }).expect(200),
  ];
  const responses = Promise.all(requests);
  try {
    await Promise.race([arrived.promise, responses]);
  } finally {
    pending.resolve();
  }
  await responses;
  assert.equal(checks, 1);
  now += READINESS_TTL_MS - 1;
  await supertest(app).get('/health').expect(200);
  assert.equal(checks, 1);
  now++;
  await supertest(app).get('/health').expect(200);
  assert.equal(checks, 2);
});

test('cached readiness failures log once per dependency check and preserve HTTP errors', async (t) => {
  let now = 1000;
  t.mock.method(performance, 'now', () => now);
  const errors: string[] = [];
  let checks = 0;
  const pending = Promise.withResolvers<void>();
  const app = createTestApp(
    {},
    {
      metricsToken: 'internal-test-token',
      logger: {
        info() {},
        warn() {},
        error(message) {
          errors.push(message);
        },
      },
      checkHealth: async () => {
        checks++;
        await pending.promise;
        throw new Error('private dependency failure');
      },
    },
  );
  const arrived = Promise.withResolvers<void>();
  let arrivals = 0;
  const listener = (req: IncomingMessage, res: ServerResponse) => {
    app(req, res);
    if (++arrivals === 2) arrived.resolve();
  };
  const responses = Promise.all([
    supertest(listener).get('/health').timeout({ deadline: 5000 }).expect(503),
    supertest(listener).get('/health').timeout({ deadline: 5000 }).expect(503),
  ]);
  try {
    await Promise.race([arrived.promise, responses]);
  } finally {
    pending.resolve();
  }
  for (const response of await responses) {
    assert.deepEqual(response.body, { type: 'error', status: 503, message: 'Service unavailable' });
  }
  now += READINESS_TTL_MS - 1;
  await supertest(app).get('/health').expect(503);
  assert.equal(checks, 1);
  assert.deepEqual(errors, ['Dependency readiness check failed']);
  const { text } = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  assert.match(
    text,
    /http_request_duration_seconds_count\{status="503",method="GET",route="\/health"\} 3/,
  );
  now++;
  await supertest(app).get('/health').expect(503);
  assert.equal(checks, 2);
  assert.equal(errors.length, 2);
});

test('liveness stays available when readiness fails', async () => {
  let checks = 0;
  const app = createTestApp(
    {},
    {
      checkHealth: async () => {
        checks++;
        throw new Error('dependency unavailable');
      },
    },
  );

  await supertest(app).get('/health').expect(503);
  await supertest(app)
    .get('/live')
    .expect('Cache-Control', 'no-store')
    .expect(200, { status: 'ok' });
  assert.equal(checks, 1);
});

test('metrics require an explicit token and request IDs are returned', async () => {
  const app = createTestApp({}, { metricsToken: 'internal-test-token' });

  const response = await supertest(app).get('/health').expect(200);
  const requestId = response.headers['x-request-id'];
  assert.ok(requestId);
  assert.match(requestId, /^[0-9a-f-]{36}$/);

  await supertest(app).get('/metrics').expect(401);
  const metrics = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  assert.match(metrics.text, /http_request_duration_seconds_count/);
  assert.match(metrics.text, /^process_resident_memory_bytes \d+$/m);
  assert.match(metrics.text, /^nodejs_eventloop_utilization \d+(?:\.\d+)?$/m);

  await supertest(createTestApp()).get('/metrics').expect(404);
});

test('HTTP logs and metrics group route templates by method, not request URLs', async () => {
  const operations: unknown[] = [];
  const app = createTestApp(
    {},
    {
      metricsToken: 'internal-test-token',
      logger: { info: (_message, meta) => operations.push(meta), warn() {}, error() {} },
    },
  );

  const lookup = `${USERS_BASE}/id/`;
  await withBearer(supertest(app).get(`${lookup}1?token=private-query-marker`)).expect(200);
  await withBearer(supertest(app).get(`${lookup}2`)).expect(200);
  await withBearer(supertest(app).head(`${lookup}2`)).expect(200);
  await withBearer(supertest(app).get(USERS_BASE)).expect(200);
  await supertest(app).get('/private-path-marker').expect(404);

  const { text } = await withBearer(supertest(app).get('/metrics'), 'internal-test-token').expect(
    200,
  );
  const count = 'http_request_duration_seconds_count';
  assert.ok(text.includes(`${count}{status="200",method="GET",route="/api/v1/users/id/:id"} 2`));
  assert.ok(text.includes(`${count}{status="200",method="HEAD",route="/api/v1/users/id/:id"} 1`));
  assert.ok(text.includes(`${count}{status="200",method="GET",route="/api/v1/users"} 1`));
  assert.ok(text.includes(`${count}{status="404",method="GET",route="unmatched"} 1`));

  const logs = JSON.stringify(operations);
  assert.match(logs, /"method":"GET","route":"\/api\/v1\/users\/id\/:id"/);
  assert.match(logs, /"method":"HEAD","route":"\/api\/v1\/users\/id\/:id"/);
  assert.match(logs, /"method":"GET","route":"\/api\/v1\/users"/);
  assert.doesNotMatch(text + logs, /private-(?:query|path)-marker|\/id\/[12]/);
});

test('API documentation serves the single OpenAPI source only when enabled', async () => {
  const enabled = createTestApp({}, { enableDocs: true });

  const response = await supertest(enabled).get('/openapi.json').expect(200);
  assert.equal(response.body.openapi, '3.0.3');
  assert.ok(response.body.paths[USERS_BASE]);
  await supertest(enabled).get('/api-docs/').expect(200);

  await supertest(createTestApp()).get('/openapi.json').expect(404);
});

test('configured proxy, CORS and successful readiness are supported', async () => {
  let checked = false;
  const app = createTestApp(
    {},
    {
      trustProxy: 1,
      corsOrigins: ['https://example.com'],
      checkHealth: async () => {
        checked = true;
      },
    },
  );

  const result = await supertest(app)
    .get('/health')
    .set('Origin', 'https://example.com')
    .expect(200);
  assert.equal(result.headers['access-control-allow-origin'], 'https://example.com');
  assert.equal(app.get('trust proxy'), 1);
  assert.equal(checked, true);
});

test('metrics reject same-length incorrect credentials', async () => {
  await withBearer(
    supertest(createTestApp({}, { metricsToken: 'abc' })).get('/metrics'),
    'xyz',
  ).expect(401);
});

test('readiness hides non-Error rejections and request body limits are enforced', async () => {
  const app = createTestApp({}, { checkHealth: () => Promise.reject(null) });

  await supertest(app).get('/health').expect(503);
  const response = await supertest(app)
    .post(USERS_BASE)
    .send({ username: 'a'.repeat(33 * 1024) })
    .expect(413);
  assert.equal(response.body.message, 'Request payload too large');
});
