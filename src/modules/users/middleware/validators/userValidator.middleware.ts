import type { NextFunction, Response } from 'express';
import type { ValidationChain } from 'express-validator';
import { body, param, query } from 'express-validator';

import {
  applyBcryptByteLimit,
  applyEmailRules,
  requireAllowedKeys,
} from '../../../../shared/middleware/field-rules.ts';
import { requestValidationError } from '../../../../shared/middleware/request-validation.ts';
import { PAGINATION } from '../../constants/pagination.ts';
import { USER_PROFILE_LIMITS } from '../../constants/user-profile-limits.ts';
import { USER_ROLE, USER_ROLES } from '../../constants/user-role.ts';
import {
  USER_CREATE_FIELDS,
  USER_MUTABLE_FIELDS,
  USER_PROFILE_FIELDS,
} from '../../models/user.model.ts';
import type { ValidatedRequest } from './user-validator.types.ts';

type FieldRulesOptions = {
  partial: boolean;
};

const CONSTRAINTS = {
  username: { min: 3, max: 25 },
  password: { min: 8 },
  id: { min: 1, max: 4_294_967_295 }, // MySQL INT UNSIGNED
  pagination: PAGINATION,
  roles: USER_ROLES,
} as const;

const CREATE_FIELDS = [...USER_CREATE_FIELDS, 'confirm_password'] as const;
const UPDATE_FIELDS = [...USER_MUTABLE_FIELDS, 'confirm_password'] as const;

function nameRules(field: (name: string) => ValidationChain): ValidationChain[] {
  return (['first_name', 'last_name'] as const).map((name) =>
    field(name)
      .isString()
      .bail()
      .trim()
      .isLength(USER_PROFILE_LIMITS.name)
      .withMessage(
        `${name} must be ${USER_PROFILE_LIMITS.name.min}-${USER_PROFILE_LIMITS.name.max} characters`,
      ),
  );
}

function newPasswordRule(field: ValidationChain): ValidationChain {
  return applyBcryptByteLimit(
    field
      .isString()
      .bail()
      .isLength({ min: CONSTRAINTS.password.min })
      .withMessage(`password must be at least ${CONSTRAINTS.password.min} characters`),
  );
}

function confirmPasswordRule(): ValidationChain {
  return body('confirm_password')
    .custom((value, { req }) =>
      req.body?.password === undefined ? value === undefined : value === req.body.password,
    )
    .withMessage('confirm_password must match password');
}

function ageRule(): ValidationChain {
  return body('age')
    .optional()
    .custom((value: unknown) => typeof value === 'number' || typeof value === 'string')
    .withMessage('age must be an integer')
    .bail()
    .isInt(USER_PROFILE_LIMITS.age)
    .withMessage(
      `age must be an integer between ${USER_PROFILE_LIMITS.age.min} and ${USER_PROFILE_LIMITS.age.max}`,
    )
    .toInt();
}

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

    ...nameRules(field),

    applyEmailRules(field('email')),

    newPasswordRule(field('password')),
    confirmPasswordRule(),
    ageRule(),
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

export const updateProfileSchema: ValidationChain[] = [
  requireAllowedKeys(USER_PROFILE_FIELDS),
  ...nameRules((name) => body(name).optional()),
  ageRule(),
];

export const changePasswordSchema: ValidationChain[] = [
  requireAllowedKeys(['current_password', 'password', 'confirm_password']),
  applyBcryptByteLimit(
    body('current_password')
      .isString()
      .bail()
      .notEmpty()
      .withMessage('current_password is required'),
  ),
  newPasswordRule(body('password')),
  confirmPasswordRule(),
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
  const error = requestValidationError(req);
  if (error) return next(error);

  req.validatedBody = extractPersistableBody((req.body ?? {}) as Record<string, unknown>);
  next();
}
