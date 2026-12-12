import type { ValidationChain } from 'express-validator';
import { body } from 'express-validator';

import {
  applyBcryptByteLimit,
  applyEmailRules,
  requireAllowedKeys,
} from '../../../shared/middleware/field-rules.ts';

export const validateLogin: ValidationChain[] = [
  requireAllowedKeys(['email', 'password']),
  applyEmailRules(body('email')),
  applyBcryptByteLimit(body('password').isString().bail().notEmpty()),
];
