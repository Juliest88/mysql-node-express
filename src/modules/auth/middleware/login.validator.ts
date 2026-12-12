import type { RequestHandler } from 'express';
import type { ValidationChain } from 'express-validator';
import { body } from 'express-validator';

import {
  applyBcryptByteLimit,
  applyEmailRules,
  requireAllowedKeys,
} from '../../../shared/middleware/field-rules.ts';
import { requestValidationError } from '../../../shared/middleware/request-validation.ts';
import type { LoginInput } from '../services/auth.types.ts';

const loginFields = {
  email: applyEmailRules(body('email')),
  password: applyBcryptByteLimit(body('password').isString().bail().notEmpty()),
} satisfies Record<keyof LoginInput, ValidationChain>;

export const validateLogin: RequestHandler[] = [
  requireAllowedKeys(Object.keys(loginFields)),
  ...Object.values(loginFields),
  (req, _res, next) => next(requestValidationError(req)),
];
