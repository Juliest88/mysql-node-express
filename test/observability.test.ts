import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { createObservability } from '../src/middleware/observability.ts';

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
  const req = { method: 'GET', url: '/private?token=secret' } as ReqArg & {
    requestId?: unknown;
  };
  const res = createMockResponse({ statusCode: 200, writableFinished: true });

  middleware(req, res as unknown as ResArg, (() => {}) as NextArg);
  res.emit('finish');
  res.emit('close');

  assert.equal(res['X-Request-ID'], req.requestId);
  assert.match(metrics(), /http_request_duration_seconds_count\{status="200"\} 1/);
  assert.equal(logs.length, 1);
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

  assert.match(metrics(), /http_request_duration_seconds_count\{status="499"\} 2/);
});
