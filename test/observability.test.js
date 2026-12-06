import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { createObservability } from '../src/middleware/observability.js';

test('request ID and metrics record a response once without sensitive fields', () => {
  const logs = [];
  const { middleware, metrics } = createObservability({ info: (...args) => logs.push(args) });
  const req = { method: 'GET', url: '/private?token=secret' };
  const res = Object.assign(new EventEmitter(), {
    statusCode: 200,
    writableFinished: true,
    setHeader(name, value) {
      this[name] = value;
    },
  });
  middleware(req, res, () => {});
  res.emit('finish');
  res.emit('close');
  assert.equal(res['X-Request-ID'], req.requestId);
  assert.match(metrics(), /http_request_duration_seconds_count\{status="200"\} 1/);
  assert.equal(logs.length, 1);
  assert.ok(!JSON.stringify(logs).includes('secret'));
});
