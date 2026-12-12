import { body, param, query, validationResult } from 'express-validator';

import { PAGINATION } from '../../config/pagination.js';
import { USER_ROLES } from '../../constants/user-role.js';
import HttpException from '../../utils/HttpException.utils.js';

const CONSTRAINTS = {
  username: { min: 3, max: 25 },
  name: { min: 3, max: 50 },
  email: { max: 254 },
  password: { min: 8, maxBytes: 72 },
  age: { min: 0, max: 150 },
  id: { min: 1, max: 4_294_967_295 }, // MySQL INT UNSIGNED
  pagination: PAGINATION,
  roles: USER_ROLES,
};

const CREATE_FIELDS = [
  'username',
  'first_name',
  'last_name',
  'email',
  'password',
  'confirm_password',
  'age',
];

const UPDATE_FIELDS = [...CREATE_FIELDS, 'role'];
const PERSISTABLE_FIELDS = UPDATE_FIELDS.filter((field) => field !== 'confirm_password');

const isWithinBcryptByteLimit = (value) =>
  Buffer.byteLength(value, 'utf8') <= CONSTRAINTS.password.maxBytes;

function requireAllowedKeys(allowedKeys) {
  const allowedSet = new Set(allowedKeys);

  return body().custom((value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Request body must be a JSON object');
    }

    const keys = Object.keys(value);
    if (keys.length === 0) {
      throw new Error('Request body cannot be empty');
    }

    const unknownKeys = keys.filter((key) => !allowedSet.has(key));
    if (unknownKeys.length > 0) {
      throw new Error(`Unknown field(s): ${unknownKeys.join(', ')}`);
    }

    return true;
  });
}

function buildUserFieldRules({ partial }) {
  const field = (name) =>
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

    field('email')
      .isString()
      .bail()
      .trim()
      .isEmail({ allow_utf8_local_part: false })
      .withMessage('email must be a valid email address')
      .isLength({ max: CONSTRAINTS.email.max })
      .customSanitizer((value) => value.toLowerCase()),

    field('password')
      .isString()
      .bail()
      .isLength({ min: CONSTRAINTS.password.min })
      .withMessage(`password must be at least ${CONSTRAINTS.password.min} characters`)
      .custom(isWithinBcryptByteLimit)
      .withMessage(`password must not exceed ${CONSTRAINTS.password.maxBytes} bytes`),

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

export const createUserSchema = [
  requireAllowedKeys(CREATE_FIELDS),
  ...buildUserFieldRules({ partial: false }),
];

export const updateUserSchema = [
  requireAllowedKeys(UPDATE_FIELDS),
  ...buildUserFieldRules({ partial: true }),
  body('role')
    .optional()
    .isIn(CONSTRAINTS.roles)
    .withMessage(`role must be one of: ${CONSTRAINTS.roles.join(', ')}`),
];

export const validateLogin = [
  requireAllowedKeys(['email', 'password']),
  body('email')
    .isString()
    .bail()
    .trim()
    .isEmail({ allow_utf8_local_part: false })
    .customSanitizer((value) => value.toLowerCase()),
  body('password')
    .isString()
    .bail()
    .notEmpty()
    .custom(isWithinBcryptByteLimit)
    .withMessage(`password must not exceed ${CONSTRAINTS.password.maxBytes} bytes`),
];

export const validateId = param('id').isInt(CONSTRAINTS.id).toInt();

export const validateUsername = param('username').trim().isLength(CONSTRAINTS.username);

export const validateList = [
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

export function validate(req, _res, next) {
  const result = validationResult(req);

  if (!result.isEmpty()) {
    const details = result.array({ onlyFirstError: true }).map((err) => ({
      field: err.type === 'field' ? err.path : 'body',
      message: err.msg,
    }));

    return next(new HttpException(400, 'Validation failed', details));
  }

  const bodyData = req.body ?? {};
  req.validatedBody = Object.fromEntries(
    PERSISTABLE_FIELDS.filter(
      (key) => Object.hasOwn(bodyData, key) && bodyData[key] !== undefined,
    ).map((key) => [key, bodyData[key]]),
  );

  next();
}
