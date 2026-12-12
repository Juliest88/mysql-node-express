import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import { createObservability } from '../src/middleware/observability.js';

function createMockResponse({ statusCode = 200, writableFinished = true, onHeader } = {}) {
  return Object.assign(new EventEmitter(), {
    statusCode,
    writableFinished,
    setHeader(name, value) {
      this[name] = value;
      onHeader?.(name, value);
    },
  });
}

test('request ID and metrics record a response once without sensitive fields', () => {
  const logs = [];
  const { middleware, metrics } = createObservability({ info: (...args) => logs.push(args) });
  const req = { method: 'GET', url: '/private?token=secret' };
  const res = createMockResponse({ statusCode: 200, writableFinished: true });

  middleware(req, res, () => {});
  res.emit('finish');
  res.emit('close');

  assert.equal(res['X-Request-ID'], req.requestId);
  assert.match(metrics(), /http_request_duration_seconds_count\{status="200"\} 1/);
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify(logs).includes('secret'));
});

test('aborted requests count as 499 and repeated status samples aggregate', () => {
  const { middleware, metrics } = createObservability({});

  for (let i = 0; i < 2; i++) {
    const res = createMockResponse({ statusCode: 200, writableFinished: false });
    middleware({ method: 'GET' }, res, () => {});
    res.emit('close');
  }

  assert.match(metrics(), /http_request_duration_seconds_count\{status="499"\} 2/);
});
