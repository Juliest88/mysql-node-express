import { body, param, validationResult } from "express-validator";
import HttpException from "../../utils/HttpException.utils.js";

const profileFields = ["username", "first_name", "last_name", "email", "age"];
const writableFields = [...profileFields, "password", "confirm_password"];

// Reject unknown fields (including role) rather than trusting req.body.
function allowBody(fields, requireUpdate = false) {
  return (req, res, next) => {
    if (!req.is("application/json")) throw new HttpException(415, "Expected application/json");
    const value = req.body;
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new HttpException(400, "Expected a JSON object");
    }
    const keys = Object.keys(value);
    if (keys.some(key => !fields.includes(key)) ||
        (requireUpdate && !keys.some(key => key !== "confirm_password"))) {
      throw new HttpException(400, "Invalid request fields");
    }
    next();
  };
}

function emailField(field) {
  return field.isString().bail().trim().isLength({ max: 100 }).bail()
    .isEmail().customSanitizer(value => value.toLowerCase());
}

function profileSchema(partial) {
  const field = name => partial ? body(name).optional() : body(name);
  return [
    field("username").isString().bail().trim().isLength({ min: 3, max: 25 }),
    field("first_name").isString().bail().trim().isLength({ min: 1, max: 50 }),
    field("last_name").isString().bail().trim().isLength({ min: 1, max: 50 }),
    emailField(field("email")),
    body("age").optional().custom(value => Number.isInteger(value) && value >= 0 && value <= 150),
  ];
}

function passwordSchema(partial) {
  const field = partial ? body("password").optional() : body("password");
  return [
    field.isString().bail().isLength({ min: 15 }).bail()
      .custom(value => Buffer.byteLength(value, "utf8") <= 72).hide(),
    body("confirm_password").custom((value, { req }) =>
      (partial && req.body.password === undefined && value === undefined) ||
      (typeof value === "string" && value === req.body.password)
    ).withMessage("Passwords must match").hide(),
  ];
}

// Return field names, not submitted values (which may contain passwords).
export function validateRequest(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const details = errors.array({ onlyFirstError: true }).map(error => ({
      field: error.path || "body",
    }));
    throw new HttpException(400, "Validation failed", details);
  }
  next();
}

export const createUserSchema = [allowBody(writableFields), ...profileSchema(false), ...passwordSchema(false)];
export const updateUserSchema = [allowBody(writableFields, true), ...profileSchema(true), ...passwordSchema(true)];
export const validateLogin = [
  allowBody(["email", "password"]),
  emailField(body("email")),
  body("password").isString().bail().notEmpty().bail()
    .custom(value => Buffer.byteLength(value, "utf8") <= 72).hide(),
];
export const validateId = [
  param("id").isInt({ min: 1, max: 2147483647 }).toInt(),
  validateRequest,
];
export const validateUsername = [
  param("username").isString().isLength({ min: 3, max: 25 }),
  validateRequest,
];
