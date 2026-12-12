import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import express from 'express';
import request from 'supertest';

import { createObservability, observeRouterMount } from '../src/shared/middleware/observability.ts';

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
