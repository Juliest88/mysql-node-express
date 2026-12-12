import { domainToASCII } from 'node:url';

import { body, param, query, validationResult } from 'express-validator';

import { PAGINATION } from '../../config/pagination.js';
import { USER_ROLES } from '../../constants/user-role.js';
import HttpException from '../../utils/HttpException.utils.js';

/** @typedef {import('express-validator').ValidationChain} ValidationChain */
/** @typedef {import('express').Request & { validatedBody?: Record<string, unknown> }} ValidatedRequest */

const CONSTRAINTS = Object.freeze({
  username: Object.freeze({ min: 3, max: 25 }),
  name: Object.freeze({ min: 3, max: 50 }),
  email: Object.freeze({ max: 254 }),
  password: Object.freeze({ min: 8, maxBytes: 72 }),
  age: Object.freeze({ min: 0, max: 150 }),
  id: Object.freeze({ min: 1, max: 4_294_967_295 }), // MySQL INT UNSIGNED
  pagination: PAGINATION,
  roles: USER_ROLES,
});

const CREATE_FIELDS = Object.freeze([
  'username',
  'first_name',
  'last_name',
  'email',
  'password',
  'confirm_password',
  'age',
]);

const UPDATE_FIELDS = Object.freeze([...CREATE_FIELDS, 'role']);
const PERSISTABLE_FIELDS = Object.freeze(
  UPDATE_FIELDS.filter((field) => field !== 'confirm_password'),
);

/**
 * @param {string} value
 * @returns {boolean}
 */
const isWithinBcryptByteLimit = (value) =>
  Buffer.byteLength(value, 'utf8') <= CONSTRAINTS.password.maxBytes;

/**
 * Rejects non-object bodies, empty payloads, and keys outside the allowlist.
 *
 * @param {readonly string[]} allowedKeys
 * @returns {ValidationChain}
 */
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

/**
 * @param {ValidationChain} chain
 * @returns {ValidationChain}
 */
function applyEmailRules(chain) {
  return chain
    .isString()
    .bail()
    .trim()
    .isEmail({ allow_utf8_local_part: false })
    .withMessage('email must be a valid email address')
    .bail()
    .customSanitizer((value) => {
      const split = value.lastIndexOf('@');
      const domain = domainToASCII(value.slice(split + 1));
      return domain ? value.slice(0, split + 1).toLowerCase() + domain : '';
    })
    .isAscii()
    .withMessage('email has an unsupported domain')
    .bail()
    .isLength({ max: CONSTRAINTS.email.max });
}

/**
 * @param {ValidationChain} chain
 * @returns {ValidationChain}
 */
function applyBcryptByteLimit(chain) {
  return chain
    .custom(isWithinBcryptByteLimit)
    .withMessage(`password must not exceed ${CONSTRAINTS.password.maxBytes} bytes`);
}

/**
 * Builds field-level validation chains shared between user creation and partial updates.
 *
 * @param {{ partial: boolean }} options
 * @returns {ValidationChain[]}
 */
function buildUserFieldRules({ partial }) {
  /** @param {string} name */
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
  applyEmailRules(body('email')),
  applyBcryptByteLimit(body('password').isString().bail().notEmpty()),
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

/**
 * Picks only defined, persistable fields from a validated request body.
 *
 * @param {Record<string, unknown>} bodyData
 * @returns {Record<string, unknown>}
 */
function extractPersistableBody(bodyData) {
  return Object.fromEntries(
    PERSISTABLE_FIELDS.filter(
      (key) => Object.hasOwn(bodyData, key) && bodyData[key] !== undefined,
    ).map((key) => [key, bodyData[key]]),
  );
}

/**
 * Terminal validation middleware that converts express-validator errors into a 400 HttpException
 * and attaches sanitized persistable fields to `req.validatedBody`.
 *
 * @param {ValidatedRequest} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
export function validate(req, _res, next) {
  const result = validationResult(req);

  if (!result.isEmpty()) {
    const details = result.array({ onlyFirstError: true }).map((err) => ({
      field: err.type === 'field' ? err.path : 'body',
      message: err.msg,
    }));

    return next(new HttpException(400, 'Validation failed', details));
  }

  req.validatedBody = extractPersistableBody(req.body ?? {});
  next();
}
