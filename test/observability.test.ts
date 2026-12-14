import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import express from 'express';
import request from 'supertest';

import { observeRouterMount } from '../src/shared/middleware/observability/observability.middleware.ts';
import { createObservability } from '../src/shared/middleware/observability/observability.ts';

type ObservabilityInstance = ReturnType<typeof createObservability>;
type ObservabilityMiddleware = ObservabilityInstance['middleware'];
type ReqArg = Parameters<ObservabilityMiddleware>[0];
type ResArg = Parameters<ObservabilityMiddleware>[1];
type NextArg = Parameters<ObservabilityMiddleware>[2];

interface MockResponseOptions {
  statusCode?: number;
  writableFinished?: boolean;
  onHeader?: (name: string, value: unknown) => void;
}

interface MockResponse extends EventEmitter {
  statusCode: number;
  writableFinished: boolean;
  setHeader(name: string, value: unknown): void;
  [key: string]: unknown;
}

function createMockResponse({
  statusCode = 200,
  writableFinished = true,
  onHeader,
}: MockResponseOptions = {}): MockResponse {
  return Object.assign(new EventEmitter(), {
    statusCode,
    writableFinished,
    setHeader(this: MockResponse, name: string, value: unknown) {
      this[name] = value;
      onHeader?.(name, value);
    },
  }) as MockResponse;
}

test('request ID and metrics record a response once without sensitive fields', () => {
  const logs: unknown[][] = [];
  const { middleware, metrics } = createObservability({
    info: (...args: unknown[]) => logs.push(args),
  });
  const req = {
    method: 'GET',
    url: '/users/id/secret?token=secret',
    baseUrl: '/users/secret',
    route: { path: '/id/:id' },
  } as unknown as ReqArg & {
    requestId?: unknown;
  };
  const res = createMockResponse({ statusCode: 200, writableFinished: true });

  middleware(req, res as unknown as ResArg, (() => {}) as NextArg);
  res.emit('finish');
  res.emit('close');

  assert.equal(res['X-Request-ID'], req.requestId);
  assert.match(
    metrics(),
    /http_request_duration_seconds_count\{status="200",method="GET",route="\/id\/:id"\} 1/,
  );
  assert.equal(logs.length, 1);
  assert.match(JSON.stringify(logs), /"route":"\/id\/:id"/);
  assert.ok(!JSON.stringify(logs).includes('secret'));
});

test('aborted requests count as 499 and repeated status samples aggregate', () => {
  const { middleware, metrics } = createObservability({ info: () => {} });

  for (let i = 0; i < 2; i++) {
    const res = createMockResponse({ statusCode: 200, writableFinished: false });
    middleware(
      { method: 'GET' } as unknown as ReqArg,
      res as unknown as ResArg,
      (() => {}) as NextArg,
    );
    res.emit('close');
  }

  assert.match(
    metrics(),
    /http_request_duration_seconds_count\{status="499",method="GET",route="unmatched"\} 2/,
  );
});

test('Express request logging uses the static handler pattern even for dynamic mounts', async () => {
  const logs: Array<Record<string, unknown> | undefined> = [];
  const { middleware, metrics } = createObservability({
    info: (_message, details) => logs.push(details),
  });
  const app = express();
  const router = express.Router();
  router.get('/members/:memberId', (_req, res) => res.sendStatus(204));
  app.use(middleware);
  app.use('/workspaces/:workspaceId', observeRouterMount('/workspaces/:workspaceId'), router);

  await request(app)
    .get('/workspaces/workspace-fixture/members/member-fixture?token=query-fixture')
    .expect(204);
  await request(app).get('/unknown/path-fixture').expect(404);

  assert.equal(logs[0]?.route, '/workspaces/:workspaceId/members/:memberId');
  assert.equal(logs[1]?.route, 'unmatched');
  assert.ok(metrics().includes('route="/workspaces/:workspaceId/members/:memberId"'));
  assert.doesNotMatch(metrics(), /(?:workspace|member|query|path)-fixture/);
  assert.doesNotMatch(JSON.stringify(logs), /(?:workspace|member|query|path)-fixture/);
});

test('metric labels escape route templates and group unrecognized methods', () => {
  const { middleware, metrics } = createObservability({});
  const req = {
    method: 'private-method-fixture',
    route: { path: '/quote"\\newline\n' },
  } as unknown as ReqArg;
  const res = createMockResponse();
  middleware(req, res as unknown as ResArg, (() => {}) as NextArg);
  res.emit('finish');
  assert.ok(metrics().includes('method="OTHER",route="/quote\\"\\\\newline\\n"'));
  assert.doesNotMatch(metrics(), /private-method-fixture/);
});

test('in-flight requests count until finish or abort, independently per app', async () => {
  const first = createObservability({});
  const second = createObservability({});
  const app = express();
  const arrived = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<void>();
  let arrivals = 0;

  app.use(first.middleware);
  app.get('/complete', async (_req, res) => {
    res.once('close', () => finished.resolve());
    if (++arrivals === 2) arrived.resolve();
    await release.promise;
    res.sendStatus(204);
  });
  app.get('/abort', (_req, res) => {
    res.once('close', () => aborted.resolve());
    if (++arrivals === 2) arrived.resolve();
  });

  const server = app.listen(0);
  const complete = request(server).get('/complete').timeout({ deadline: 5000 }).expect(204);
  const abort = request(server).get('/abort').timeout({ deadline: 5000 });
  const completed = complete.then((response) => response);
  const cancelled = abort.catch((error: unknown) => error);

  try {
    await Promise.race([
      arrived.promise,
      completed.then(() => assert.fail('Request completed before release')),
      cancelled.then(() => assert.fail('Request aborted before both arrived')),
    ]);
    assert.match(first.metrics(), /^http_requests_in_flight 2$/m);
    assert.match(second.metrics(), /^http_requests_in_flight 0$/m);

    release.resolve();
    await completed;
    await finished.promise;
    assert.match(first.metrics(), /^http_requests_in_flight 1$/m);

    abort.abort();
    await aborted.promise;
    assert.match(first.metrics(), /^http_requests_in_flight 0$/m);
    assert.match(
      first.metrics(),
      /http_request_duration_seconds_count\{status="499",method="GET",route="\/abort"\} 1/,
    );
  } finally {
    release.resolve();
    abort.abort();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await completed.catch(() => {});
  }
});

test('process CPU and event loop delay metrics use seconds and finite values', () => {
  const { metrics } = createObservability({});
  const report = metrics();
  for (const metric of [
    'process_cpu_user_seconds_total',
    'process_cpu_system_seconds_total',
    'nodejs_eventloop_delay_p99_seconds',
    'nodejs_eventloop_delay_max_seconds',
  ]) {
    const line = report.split('\n').find((entry) => entry.startsWith(`${metric} `));
    assert.ok(line, metric);
    const value = Number(line.split(' ')[1]);
    assert.ok(Number.isFinite(value) && value >= 0, metric);
    assert.match(
      report,
      new RegExp(`# TYPE ${metric} ${metric.endsWith('_total') ? 'counter' : 'gauge'}`),
    );
  }
});
