import assert from 'node:assert/strict';
import { test } from 'node:test';

import { body, oneOf } from 'express-validator';

import { createUserController } from '../src/controllers/user.controller.js';
import {
  createUserSchema,
  validate,
} from '../src/middleware/validators/userValidator.middleware.js';

const DEFAULT_PAGINATION = Object.freeze({ limit: 100, after: 0 });

test('controller supplies default pagination when query validation did not supply fields', async () => {
  const controller = createUserController({
    list: async (options) => {
      assert.deepEqual(options, DEFAULT_PAGINATION);
      return [];
    },
  });

  await controller.list({}, { json: (rows) => assert.deepEqual(rows, []) });
});

test('validation handles missing bodies and does not persist undefined fields', () => {
  for (const req of [{}, { body: { age: undefined, username: 'fixture' } }]) {
    validate(req, {}, (error) => assert.equal(error, undefined));
    assert.deepEqual(req.validatedBody, req.body ? { username: 'fixture' } : {});
  }
});

test('validation reports alternative validation errors against the request body', async () => {
  const req = { body: { username: 'x' } };

  await oneOf([body('username').isEmail(), body('username').isLength({ min: 10 })]).run(req);

  validate(req, {}, (error) => {
    assert.equal(error.status, 400);
    assert.equal(error.details[0].field, 'body');
  });
});

test('validation rejects non-object bodies before accepting field values', async () => {
  for (const rawBody of [null, 'invalid', [], {}]) {
    const req = { body: rawBody };

    await createUserSchema[0].run(req);
    validate(req, {}, (error) => assert.equal(error.status, 400));
  }
});
