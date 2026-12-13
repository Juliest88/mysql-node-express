import assert from 'node:assert/strict';
import { test } from 'node:test';

import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';
import {
  createErrorMiddleware,
  MAX_ERROR_DETAILS,
} from '../src/shared/middleware/error.middleware.ts';
import { DomainError } from '../src/shared/models/domain-error.ts';
import HttpException from '../src/shared/utils/http-exception.utils.ts';

type ErrorMiddleware = ReturnType<typeof createErrorMiddleware>;
type ErrorArg = Parameters<ErrorMiddleware>[0];
type RequestArg = Parameters<ErrorMiddleware>[1];
type ResponseArg = Parameters<ErrorMiddleware>[2];
type NextArg = Parameters<ErrorMiddleware>[3];

interface MockResponse {
  code?: number;
  body?: {
    type?: string;
    status?: number;
    message?: string;
    details?: unknown[];
  };
  status(code: number): this;
  json(body: NonNullable<MockResponse['body']>): void;
}

function invoke(error: unknown) {
  const logs: unknown[][] = [];
  const response: MockResponse = {
    status(code: number) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  const middleware = createErrorMiddleware({ error: (...args: unknown[]) => logs.push(args) });

  middleware(
    error as ErrorArg,
    { method: 'GET', requestId: 'fixture' } as unknown as RequestArg,
    response as unknown as ResponseArg,
    assert.fail as unknown as NextArg,
  );

  return { response, logs };
}

test('errors with sent headers are forwarded unchanged', () => {
  const error = new Error('fixture');

  createErrorMiddleware({ error: () => {} })(
    error as unknown as ErrorArg,
    {} as unknown as RequestArg,
    { headersSent: true } as unknown as ResponseArg,
    ((actual: unknown) => {
      assert.equal(actual, error);
    }) as unknown as NextArg,
  );
});

test('error middleware normalizes statuses and never exposes server error details', () => {
  const serverErrors: unknown[] = [
    null,
    { status: 200 },
    { status: 600 },
    { status: 400.5 },
    { status: 500, message: 'private', details: ['private'] },
    new HttpException(500, 'private', ['private']),
  ];

  for (const error of serverErrors) {
    const { response, logs } = invoke(error);

    assert.equal(response.code, 500);
    assert.deepEqual(response.body, {
      type: 'error',
      status: 500,
      message: 'Internal server error',
    });
    assert.equal(logs.length, 1);
    assert.doesNotMatch(JSON.stringify(logs), /private/);
  }
});

test('unknown client errors retain status without exposing messages or nested details', () => {
  const details = [{ message: 'private diagnostic', context: { token: 'private' } }];
  for (const error of [
    { status: 422, name: 'HttpException', message: 'private', details },
    Object.assign(new Error('private'), { statusCode: 422, details }),
    { status: 422, type: 'constructor', details },
    { status: 422, message: 42 },
    { status: 422, type: 'unknown', message: '' },
  ]) {
    const { response, logs } = invoke(error);
    assert.equal(response.code, 422);
    assert.deepEqual(response.body, { type: 'error', status: 422, message: 'Request failed' });
    assert.equal(logs.length, 0);
  }
});

test('parser errors expose only the mapped public message', () => {
  for (const [status, type, message] of [
    [400, 'entity.parse.failed', 'Invalid JSON'],
    [413, 'entity.too.large', 'Request payload too large'],
  ] as const) {
    const { response } = invoke({
      statusCode: status,
      type,
      message: 'private',
      details: ['private'],
    });
    assert.equal(response.code, status);
    assert.deepEqual(response.body, { type: 'error', status, message });
  }
});

test('recognized application errors retain public messages and status codes', () => {
  assert.equal(invoke(new HttpException(400, '')).response.body?.message, 'Request failed');
  for (const [error, status] of [
    [new DomainError('USER_NOT_FOUND', 'User not found'), 404],
    [new InfrastructureError('DATABASE_INVALID_VALUE', 'Invalid field value'), 422],
    [new HttpException(429, 'Too many requests'), 429],
  ] as const) {
    const { response } = invoke(error);
    assert.equal(response.code, status);
    assert.deepEqual(response.body, { type: 'error', status, message: error.message });
  }
});

test('client error details are bounded without changing their order', () => {
  const details = Array.from({ length: MAX_ERROR_DETAILS + 1 }, (_, i) => ({
    field: `field${i}`,
    message: 'Invalid field',
  }));
  const { response } = invoke(new HttpException(400, 'Validation failed', details));

  assert.deepEqual(response.body?.details, details.slice(0, MAX_ERROR_DETAILS));
});

test('database deadlines become a safe HTTP 503 only at the HTTP boundary', () => {
  const failure = new InfrastructureError('DB_COMMAND_TIMEOUT', 'private dependency diagnostics');
  assert.equal(Object.hasOwn(failure, 'status'), false);
  const { response, logs } = invoke(failure);
  assert.equal(response.code, 503);
  assert.deepEqual(response.body, { type: 'error', status: 503, message: 'Service unavailable' });
  assert.doesNotMatch(JSON.stringify(logs), /private dependency diagnostics/);
});

test('a database deadlock is logged without exposing the driver message', () => {
  const failure = new InfrastructureError('DB_DEADLOCK', 'Database deadlock', {
    cause: new Error('private SQL and lock details'),
  });
  const { response, logs } = invoke(failure);
  assert.equal(response.code, 503);
  assert.deepEqual(response.body, { type: 'error', status: 503, message: 'Service unavailable' });
  assert.match(JSON.stringify(logs), /DB_DEADLOCK/);
  assert.match(JSON.stringify(logs), /InfrastructureError/);
  assert.doesNotMatch(JSON.stringify(logs), /private SQL and lock details/);
});

test('pool capacity failures return a sanitized 503', () => {
  const { response } = invoke(new InfrastructureError('DB_UNAVAILABLE', 'Queue limit reached.'));
  assert.deepEqual(response.body, { type: 'error', status: 503, message: 'Service unavailable' });
});
