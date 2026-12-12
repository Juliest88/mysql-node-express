import type { NextFunction, Response } from 'express';
import type { ValidationChain } from 'express-validator';
import { body, param, query, validationResult } from 'express-validator';

import {
  applyBcryptByteLimit,
  applyEmailRules,
  requireAllowedKeys,
} from '../../../../shared/middleware/field-rules.ts';
import HttpException from '../../../../shared/utils/HttpException.utils.ts';
import { PAGINATION } from '../../constants/pagination.ts';
import { USER_ROLE, USER_ROLES } from '../../constants/user-role.ts';
import { USER_CREATE_FIELDS, USER_MUTABLE_FIELDS } from '../../models/user.model.ts';
import type { ValidatedRequest } from './user-validator.types.ts';

type ValidationErrorDetail = {
  field: string;
  message: unknown;
};

type FieldRulesOptions = {
  partial: boolean;
};

const CONSTRAINTS = {
  username: { min: 3, max: 25 },
  name: { min: 3, max: 50 },
  password: { min: 8 },
  age: { min: 0, max: 150 },
  id: { min: 1, max: 4_294_967_295 }, // MySQL INT UNSIGNED
  pagination: PAGINATION,
  roles: USER_ROLES,
} as const;

const CREATE_FIELDS = [...USER_CREATE_FIELDS, 'confirm_password'] as const;
const UPDATE_FIELDS = [...USER_MUTABLE_FIELDS, 'confirm_password'] as const;

/**
 * Builds field-level validation chains shared between user creation and partial updates.
 */
function buildUserFieldRules({ partial }: FieldRulesOptions): ValidationChain[] {
  const field = (name: string) =>
    partial
      ? body(name).optional()
      : body(name).exists({ values: 'null' }).withMessage(`${name} is required`).bail();

  return [
    field('username')
      .isString()
      .bail()
      .trim()
      .isLength(CONSTRAINTS.username)
      .withMessage(
        `username must be ${CONSTRAINTS.username.min}-${CONSTRAINTS.username.max} characters`,
      ),

    ...['first_name', 'last_name'].map((name) =>
      field(name)
        .isString()
        .bail()
        .trim()
        .isLength(CONSTRAINTS.name)
        .withMessage(`${name} must be ${CONSTRAINTS.name.min}-${CONSTRAINTS.name.max} characters`),
    ),

    applyEmailRules(field('email')),

    applyBcryptByteLimit(
      field('password')
        .isString()
        .bail()
        .isLength({ min: CONSTRAINTS.password.min })
        .withMessage(`password must be at least ${CONSTRAINTS.password.min} characters`),
    ),

    body('confirm_password')
      .custom((value, { req }) =>
        req.body?.password === undefined ? value === undefined : value === req.body.password,
      )
      .withMessage('confirm_password must match password'),

    body('age')
      .optional()
      .isInt(CONSTRAINTS.age)
      .withMessage(
        `age must be an integer between ${CONSTRAINTS.age.min} and ${CONSTRAINTS.age.max}`,
      )
      .toInt(),
  ];
}

export const createUserSchema: ValidationChain[] = [
  requireAllowedKeys(CREATE_FIELDS),
  ...buildUserFieldRules({ partial: false }),
];

export const updateUserSchema: ValidationChain[] = [
  requireAllowedKeys(UPDATE_FIELDS),
  ...buildUserFieldRules({ partial: true }),
  body('role')
    .optional()
    .customSanitizer((role: unknown) => (role === 'SuperUser' ? USER_ROLE.MEMBER : role))
    .isIn(CONSTRAINTS.roles)
    .withMessage(`role must be one of: ${CONSTRAINTS.roles.join(', ')}`),
];

export const validateId: ValidationChain = param('id').isInt(CONSTRAINTS.id).toInt();

export const validateUsername: ValidationChain = param('username')
  .trim()
  .isLength(CONSTRAINTS.username);

export const validateList: ValidationChain[] = [
  query('limit')
    .optional()
    .isString()
    .bail()
    .isInt({ min: CONSTRAINTS.pagination.minLimit, max: CONSTRAINTS.pagination.maxLimit })
    .toInt(),
  query('after')
    .optional()
    .isString()
    .bail()
    .isInt({ min: CONSTRAINTS.pagination.minAfter, max: CONSTRAINTS.id.max })
    .toInt(),
];

/**
 * Picks only defined, persistable fields from a validated request body.
 */
function extractPersistableBody(bodyData: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    USER_MUTABLE_FIELDS.filter(
      (key) => Object.hasOwn(bodyData, key) && bodyData[key] !== undefined,
    ).map((key) => [key, bodyData[key]]),
  );
}

/**
 * Terminal validation middleware that converts express-validator errors into a 400 HttpException
 * and attaches sanitized persistable fields to `req.validatedBody`.
 */
export function validate(req: ValidatedRequest, _res: Response, next: NextFunction): void {
  const result = validationResult(req);

  if (!result.isEmpty()) {
    const details: ValidationErrorDetail[] = result.array({ onlyFirstError: true }).map((err) => ({
      field: err.type === 'field' ? err.path : 'body',
      message: err.msg,
    }));

    return next(new HttpException(400, 'Validation failed', details));
  }

  req.validatedBody = extractPersistableBody((req.body ?? {}) as Record<string, unknown>);
  next();
}
