import type { Request } from 'express';
import { validationResult } from 'express-validator';

import HttpException from '../utils/HttpException.utils.ts';

/** Return the standard HTTP error without selecting or mutating request fields. */
export function requestValidationError(req: Request): HttpException | undefined {
  const result = validationResult(req);
  if (result.isEmpty()) return undefined;

  const details = result.array({ onlyFirstError: true }).map((error) => ({
    field: error.type === 'field' ? error.path : 'body',
    message: error.msg as unknown,
  }));

  return new HttpException(400, 'Validation failed', details);
}
