import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Request } from 'express';
import { body, oneOf } from 'express-validator';

import { createUserController } from '../src/modules/users/controllers/user.controller.ts';
import {
  createUserSchema,
  validate,
} from '../src/modules/users/middleware/validators/userValidator.middleware.ts';

type ControllerService = Parameters<typeof createUserController>[0];
type ListOptions = Parameters<ControllerService['list']>[0];
type ControllerReqArg = Parameters<ReturnType<typeof createUserController>['list']>[0];
type ControllerResArg = Parameters<ReturnType<typeof createUserController>['list']>[1];
type ValidateReqArg = Parameters<typeof validate>[0];
type ValidateResArg = Parameters<typeof validate>[1];
type ValidateNextArg = Parameters<typeof validate>[2];

interface ValidationHttpError {
  status?: number;
  details?: Array<{ field?: string }>;
}

interface MockValidatorRequest {
  body?: unknown;
  validatedBody?: Record<string, unknown>;
}

const DEFAULT_PAGINATION: ListOptions = Object.freeze({ limit: 100, after: 0 });

test('controller supplies default pagination when query validation did not supply fields', async () => {
  const controller = createUserController({
    list: async (options: ListOptions) => {
      assert.deepEqual(options, DEFAULT_PAGINATION);
      return [];
    },
  } as unknown as ControllerService);

  await controller.list(
    {} as unknown as ControllerReqArg,
    { json: (rows: unknown) => assert.deepEqual(rows, []) } as unknown as ControllerResArg,
  );
});

test('validation handles missing bodies and does not persist undefined fields', () => {
  const requests: MockValidatorRequest[] = [{}, { body: { age: undefined, username: 'fixture' } }];

  for (const req of requests) {
    validate(
      req as unknown as ValidateReqArg,
      {} as ValidateResArg,
      ((error?: unknown) => {
        assert.equal(error, undefined);
      }) as ValidateNextArg,
    );
    assert.deepEqual(req.validatedBody, req.body ? { username: 'fixture' } : {});
  }
});

test('validation reports alternative validation errors against the request body', async () => {
  const req: MockValidatorRequest = { body: { username: 'x' } };

  await oneOf([body('username').isEmail(), body('username').isLength({ min: 10 })]).run(
    req as unknown as Request,
  );

  validate(
    req as unknown as ValidateReqArg,
    {} as ValidateResArg,
    ((error?: unknown) => {
      const err = error as ValidationHttpError | undefined;
      assert.equal(err?.status, 400);
      assert.equal(err?.details?.[0]?.field, 'body');
    }) as ValidateNextArg,
  );
});

test('validation rejects non-object bodies before accepting field values', async () => {
  const invalidBodies: unknown[] = [null, 'invalid', [], {}];
  const [bodyValidator] = createUserSchema;
  assert.ok(bodyValidator);

  for (const rawBody of invalidBodies) {
    const req: MockValidatorRequest = { body: rawBody };

    await bodyValidator.run(req as unknown as Request);
    validate(
      req as unknown as ValidateReqArg,
      {} as ValidateResArg,
      ((error?: unknown) => {
        const err = error as ValidationHttpError | undefined;
        assert.equal(err?.status, 400);
      }) as ValidateNextArg,
    );
  }
});
