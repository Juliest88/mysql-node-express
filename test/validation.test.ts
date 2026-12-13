import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Request } from 'express';
import { body, oneOf } from 'express-validator';

import { createUserController } from '../src/modules/users/controllers/user.controller.ts';
import { createUserSchema } from '../src/modules/users/middleware/validators/user-validator.middleware.ts';
import { requireValidRequest } from '../src/shared/middleware/request-validation.ts';

type ControllerService = Parameters<typeof createUserController>[0];
type ListOptions = Parameters<ControllerService['list']>[0];
type ControllerReqArg = Parameters<ReturnType<typeof createUserController>['list']>[0];
type ControllerResArg = Parameters<ReturnType<typeof createUserController>['list']>[1];
type ValidateReqArg = Parameters<typeof requireValidRequest>[0];
type ValidateResArg = Parameters<typeof requireValidRequest>[1];
type ValidateNextArg = Parameters<typeof requireValidRequest>[2];

interface ValidationHttpError {
  status?: number;
  details?: Array<{ field?: string }>;
}

interface MockValidatorRequest {
  body?: unknown;
}

const DEFAULT_PAGINATION: ListOptions = Object.freeze({ limit: 101, after: 0 });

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

test('registration reads normalized request values without passing confirmation to the service', async () => {
  const expected = {
    username: 'fixture',
    email: 'fixture@example.com',
    first_name: 'First',
    last_name: 'Last',
    password: 'fixture-password',
  };
  const req = {
    body: {
      ...expected,
      first_name: ' First ',
      email: 'FIXTURE@EXAMPLE.COM',
      confirm_password: expected.password,
    },
  } as unknown as Request;

  for (const chain of createUserSchema) await chain.run(req);
  requireValidRequest(
    req,
    {} as ValidateResArg,
    ((error?: unknown) => assert.equal(error, undefined)) as ValidateNextArg,
  );
  const controller = createUserController({
    async register(input: unknown) {
      assert.deepEqual(input, expected);
    },
  } as unknown as ControllerService);
  const response = {
    status(code: number) {
      assert.equal(code, 202);
      return this;
    },
    json: () => {},
  } as unknown as ControllerResArg;
  await controller.register(req, response);
});

test('validation reports alternative validation errors against the request body', async () => {
  const req: MockValidatorRequest = { body: { username: 'x' } };

  await oneOf([body('username').isEmail(), body('username').isLength({ min: 10 })]).run(
    req as unknown as Request,
  );

  requireValidRequest(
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
    requireValidRequest(
      req as unknown as ValidateReqArg,
      {} as ValidateResArg,
      ((error?: unknown) => {
        const err = error as ValidationHttpError | undefined;
        assert.equal(err?.status, 400);
      }) as ValidateNextArg,
    );
  }
});
