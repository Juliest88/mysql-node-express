import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { safeErrorDiagnostics } from '../src/shared/utils/error-diagnostics.utils.ts';

const source = new URL('../src/server.ts', import.meta.url);
const unavailable = { name: 'Error', diagnostic: 'Unexpected server failure' };

test('diagnostics preserve allowlisted error classifications but never emit raw text', () => {
  const error = {
    name: 'ConfigError',
    code: 'ECONNREFUSED',
    message: 'connection detail that must not be logged',
  };
  assert.deepEqual(safeErrorDiagnostics(error), {
    name: 'ConfigError',
    code: 'ECONNREFUSED',
    diagnostic: 'Dependency refused the connection',
  });
  assert.deepEqual(safeErrorDiagnostics({ name: 'private', code: 'private' }), unavailable);
  assert.deepEqual(safeErrorDiagnostics(null), unavailable);
});

test('diagnostics retain only bounded source locations and omit multiline error text', () => {
  const error = new TypeError(`private details\n    at ${source.href}:982:83`);
  const localPath = fileURLToPath(source);
  error.stack = [
    Error.prototype.toString.call(error),
    'non-frame text',
    '    at node:internal/event_target:1:2',
    '    at name (file:///private/path/vendor.ts:3:4)',
    `    at ${source.href.replace('server.ts', '.not-a-source')}:5:6`,
    `    at functionName (${source.href}:7:8)`,
    `    at ${localPath}:9:10`,
    ...Array.from({ length: 8 }, (_, index) => `    at ${source.href}:11:${index + 1}`),
  ].join('\n');

  assert.deepEqual(safeErrorDiagnostics(error), {
    name: 'TypeError',
    diagnostic: 'Unexpected server failure',
    frames: ['src/server.ts:7:8', 'src/server.ts:9:10'].concat(
      Array.from({ length: 6 }, (_, index) => `src/server.ts:11:${index + 1}`),
    ),
  });
});

test('missing or nonstandard stacks and error property access failures are safe', () => {
  const missing = new Error('private');
  delete missing.stack;
  assert.deepEqual(safeErrorDiagnostics(missing), unavailable);

  const nonstandard = new Error('private');
  nonstandard.stack = `    at ${source.href}:1:2`;
  assert.deepEqual(safeErrorDiagnostics(nonstandard), unavailable);

  const error = Object.defineProperty({}, 'code', {
    get() {
      throw new Error('private');
    },
  });
  assert.deepEqual(safeErrorDiagnostics(error), unavailable);
});

test('Redis rate limiter outages retain the diagnostic code without logging dependency details', () => {
  const cause = { code: 'ECONNREFUSED', message: 'private connection details' };
  const failure = {
    name: 'HttpException',
    code: 'REDIS_RATE_LIMIT_UNAVAILABLE',
    message: 'private outage details',
    cause,
  };
  assert.deepEqual(safeErrorDiagnostics(failure), {
    name: 'HttpException',
    code: 'REDIS_RATE_LIMIT_UNAVAILABLE',
    diagnostic: 'Redis-backed rate limiter is unavailable',
  });
});
