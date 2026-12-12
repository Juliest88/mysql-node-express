import assert from 'node:assert/strict';
import { test } from 'node:test';

import { InfrastructureError } from '../src/shared/errors/infrastructure-error.ts';
import {
  createErrorMiddleware,
  MAX_ERROR_DETAILS,
} from '../src/shared/middleware/error.middleware.ts';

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

interface MockClientError {
  status?: number;
  statusCode?: number;
  type?: string;
  message?: string | number;
  details?: unknown[];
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

test('client errors keep safe details and map parser errors', () => {
  const clientCases: Array<[MockClientError, string]> = [
    [{ statusCode: 413, type: 'entity.too.large' }, 'Request payload too large'],
    [{ status: 400, type: 'unknown', message: '' }, 'Request failed'],
    [{ status: 400, message: 42 }, 'Request failed'],
    [{ status: 400, message: 'Invalid field', details: ['field'] }, 'Invalid field'],
  ];

  for (const [error, message] of clientCases) {
    const { response, logs } = invoke(error);

    assert.equal(response.body?.message, message);
    assert.equal(response.code, error.status ?? error.statusCode);
    assert.equal(logs.length, 0);
    assert.deepEqual(response.body?.details, error.details);
  }
});

test('client error details are bounded without changing their order', () => {
  const details = Array.from({ length: MAX_ERROR_DETAILS + 1 }, (_, i) => ({
    field: `field${i}`,
    message: 'Invalid field',
  }));
  const { response } = invoke({ status: 400, details });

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
