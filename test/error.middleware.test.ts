import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createErrorMiddleware, MAX_ERROR_DETAILS } from '../src/middleware/error.middleware.ts';

function invoke(error) {
  const logs = [];
  const response = {
    status(code) {
      this.code = code;
      return this;
    },
    json(body) {
      this.body = body;
    },
  };
  const middleware = createErrorMiddleware({ error: (...args) => logs.push(args) });

  middleware(error, { method: 'GET', requestId: 'fixture' }, response, assert.fail);

  return { response, logs };
}

test('errors with sent headers are forwarded unchanged', () => {
  const error = new Error('fixture');

  createErrorMiddleware({})(error, {}, { headersSent: true }, (actual) => {
    assert.equal(actual, error);
  });
});

test('error middleware normalizes statuses and never exposes server error details', () => {
  const serverErrors = [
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
  const clientCases = [
    [{ statusCode: 413, type: 'entity.too.large' }, 'Request payload too large'],
    [{ status: 400, type: 'unknown', message: '' }, 'Request failed'],
    [{ status: 400, message: 42 }, 'Request failed'],
    [{ status: 400, message: 'Invalid field', details: ['field'] }, 'Invalid field'],
  ];

  for (const [error, message] of clientCases) {
    const { response, logs } = invoke(error);

    assert.equal(response.body.message, message);
    assert.equal(response.code, error.status ?? error.statusCode);
    assert.equal(logs.length, 0);
    assert.deepEqual(response.body.details, error.details);
  }
});

test('client error details are bounded without changing their order', () => {
  const details = Array.from({ length: MAX_ERROR_DETAILS + 1 }, (_, i) => ({
    field: `field${i}`,
    message: 'Invalid field',
  }));
  const { response } = invoke({ status: 400, details });

  assert.deepEqual(response.body.details, details.slice(0, MAX_ERROR_DETAILS));
});
