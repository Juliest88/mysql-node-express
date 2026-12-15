import { body, param, validationResult } from "express-validator";
import HttpException from "../../utils/HttpException.utils.js";

const profileFields = ["username", "first_name", "last_name", "email", "age"];
const writableFields = [...profileFields, "password", "confirm_password"];
function allowedBody(fields, requireUpdate = false) {
  return body().custom(value => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const keys = Object.keys(value);
    return keys.every(key => fields.includes(key)) && (!requireUpdate || keys.some(key => key !== "confirm_password"));
  }).withMessage("Invalid request fields");
}
function emailField(field) {
  return field.isString().bail().trim().isLength({ max: 100 }).bail().isEmail().customSanitizer(value => value.toLowerCase());
}
function profileSchema(partial) {
  const field = name => partial ? body(name).optional() : body(name);
  return [
    field("username").isString().bail().trim().isLength({ min: 3, max: 25 }),
    field("first_name").isString().bail().trim().isLength({ min: 1, max: 50 }),
    field("last_name").isString().bail().trim().isLength({ min: 1, max: 50 }),
    emailField(field("email")),
    body("age").optional().isInt({ min: 0, max: 150 }).toInt(),
  ];
}
function passwordSchema(partial) {
  const field = partial ? body("password").optional() : body("password");
  return [
    field.isString().bail().isLength({ min: 15 }).bail().custom(value => Buffer.byteLength(value, "utf8") <= 72),
    body("confirm_password").custom((value, { req }) =>
      (partial && req.body?.password === undefined && value === undefined) ||
      (typeof value === "string" && value === req.body?.password)
    ).withMessage("Passwords must match"),
  ];
}
const createUserSchema = [allowedBody(writableFields), ...profileSchema(false), ...passwordSchema(false)];
const updateUserSchema = [allowedBody(writableFields, true), ...profileSchema(true), ...passwordSchema(true)];
const validateLogin = [
  allowedBody(["email", "password"]),
  emailField(body("email")),
  body("password").isString().bail().notEmpty().bail().custom(value => Buffer.byteLength(value, "utf8") <= 72),
];
const validateId = [
  param("id").isInt({ min: 1, max: 2147483647 }).toInt(),
  (req, res, next) => {
    if (!validationResult(req).isEmpty()) throw new HttpException(400, "Invalid user ID");
    next();
  },
];
export { createUserSchema, updateUserSchema, validateLogin, validateId };
