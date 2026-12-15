import { body, param, validationResult } from "express-validator";
import HttpException from "../../utils/HttpException.utils.js";

const profileFields = ["first_name", "last_name", "age"];
const registrationFields = [
  "username", "email", "password", "confirm_password", ...profileFields,
];

// Reject fields that the client is not allowed to set.
function allowBody(fields) {
  return (req, res, next) => {
    if (!req.is("application/json")) {
      throw new HttpException(415, "Expected application/json");
    }
    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) {
      throw new HttpException(400, "Expected a JSON object");
    }
    const keys = Object.keys(req.body);
    if (!keys.length || keys.some((key) => !fields.includes(key))) {
      throw new HttpException(400, "Invalid request fields");
    }
    next();
  };
}

function nameField(field) {
  return field.isString().bail().trim().isLength({ min: 1, max: 50 });
}

function emailField() {
  return body("email")
    .isString().bail().trim().isLength({ max: 100 }).bail()
    .isEmail().customSanitizer((value) => value.toLowerCase());
}

function ageField() {
  return body("age").optional()
    .custom((value) => Number.isInteger(value) && value >= 0 && value <= 150);
}

export const createUserSchema = [
  allowBody(registrationFields),
  body("username").isString().bail().trim().isLength({ min: 3, max: 25 }),
  nameField(body("first_name")),
  nameField(body("last_name")),
  emailField(),
  ageField(),
  body("password").isString().bail().isLength({ min: 15 }).bail()
    .custom((value) => Buffer.byteLength(value, "utf8") <= 72).hide(),
  body("confirm_password")
    .custom((value, { req }) => typeof value === "string" && value === req.body.password)
    .withMessage("Passwords must match").hide(),
];

// A profile update does not change login credentials or permissions.
export const updateUserSchema = [
  allowBody(profileFields),
  nameField(body("first_name").optional()),
  nameField(body("last_name").optional()),
  ageField(),
];

export const validateLogin = [
  allowBody(["email", "password"]),
  emailField(),
  body("password").isString().bail().notEmpty().bail()
    .custom((value) => Buffer.byteLength(value, "utf8") <= 72).hide(),
];

// Report invalid field names, never the submitted values (which may be passwords).
export function validateRequest(req, res, next) {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    const details = errors.array({ onlyFirstError: true }).map((error) => ({
      field: error.path || "body",
    }));
    throw new HttpException(400, "Validation failed", details);
  }
  next();
}

export const validateId = [
  param("id").isInt({ min: 1, max: 2147483647 }).toInt(),
  validateRequest,
];

export const validateUsername = [
  param("username").isString().isLength({ min: 3, max: 25 }),
  validateRequest,
];
