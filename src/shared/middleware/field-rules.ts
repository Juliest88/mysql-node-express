import { domainToASCII } from 'node:url';

import type { ValidationChain } from 'express-validator';
import { body } from 'express-validator';

const EMAIL_MAX_LENGTH = 254;
const BCRYPT_MAX_BYTES = 72;

const isWithinBcryptByteLimit = (value: string): boolean =>
  Buffer.byteLength(value, 'utf8') <= BCRYPT_MAX_BYTES;

/**
 * Rejects non-object bodies, empty payloads, and keys outside the allowlist.
 */
export function requireAllowedKeys(allowedKeys: readonly string[]): ValidationChain {
  const allowedSet = new Set(allowedKeys);

  return body().custom((value: unknown) => {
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

export function applyEmailRules(chain: ValidationChain): ValidationChain {
  return chain
    .isString()
    .bail()
    .trim()
    .isEmail({ allow_utf8_local_part: false })
    .withMessage('email must be a valid email address')
    .bail()
    .customSanitizer((value: string) => {
      const split = value.lastIndexOf('@');
      const domain = domainToASCII(value.slice(split + 1));
      return domain ? value.slice(0, split + 1).toLowerCase() + domain : '';
    })
    .isAscii()
    .withMessage('email has an unsupported domain')
    .bail()
    .isLength({ max: EMAIL_MAX_LENGTH });
}

export function applyBcryptByteLimit(chain: ValidationChain): ValidationChain {
  return chain
    .custom(isWithinBcryptByteLimit)
    .withMessage(`password must not exceed ${BCRYPT_MAX_BYTES} bytes`);
}
