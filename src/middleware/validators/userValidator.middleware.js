import { body, param, query, validationResult } from 'express-validator';
import HttpException from '../../utils/HttpException.utils.js';

const fields = ['username', 'first_name', 'last_name', 'email', 'password', 'confirm_password', 'age'];
function userFields(partial) {
  const field = name => partial ? body(name).optional() : body(name).exists().bail();
  return [
    field('username').isString().bail().trim().isLength({ min: 3, max: 25 }),
    ...['first_name', 'last_name'].map(name => field(name).isString().bail().trim().isLength({ min: 3, max: 50 })),
    field('email').isString().bail().trim().isEmail().isLength({ max: 100 }).normalizeEmail(),
    field('password').isString().bail().isLength({ min: 8, max: 72 }).custom(value => Buffer.byteLength(value) <= 72),
    body('confirm_password').custom((value, { req }) => req.body?.password === undefined ? value === undefined : value === req.body.password),
    body('age').optional().isInt({ min: 0, max: 150 }).toInt(),
  ];
}
const allowed = keys => body().custom(value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 && Object.keys(value).every(key => keys.includes(key)));
export const createUserSchema = [allowed(fields), ...userFields(false)];
export const updateUserSchema = [allowed([...fields, 'role']), ...userFields(true), body('role').optional().isIn(['Admin', 'SuperUser'])];
export const validateLogin = [allowed(['email', 'password']), body('email').isString().bail().trim().isEmail().normalizeEmail(), body('password').isString().bail().notEmpty().custom(value => Buffer.byteLength(value) <= 72)];
export const validateId = param('id').isInt({ min: 1, max: 2147483647 });
export const validateUsername = param('username').isLength({ min: 3, max: 25 });
export const validateList = [query('limit').optional().isInt({ min: 1, max: 100 }), query('after').optional().isInt({ min: 0, max: 2147483647 })];
export function validate(req, res, next) {
  if (!validationResult(req).isEmpty()) throw new HttpException(400, 'Validation failed');
  const data = req.body ?? {};
  req.validatedBody = Object.fromEntries([...fields, 'role'].filter(key => Object.hasOwn(data, key) && data[key] !== undefined).map(key => [key, data[key]]));
  next();
}
