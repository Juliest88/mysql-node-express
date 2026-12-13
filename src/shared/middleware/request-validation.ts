import type { Request, RequestHandler } from 'express';
import { validationResult } from 'express-validator';

import HttpException from '../utils/http-exception.utils.ts';

/** Return the standard HTTP error without selecting or mutating request fields. */
function requestValidationError(req: Request): HttpException | undefined {
  const result = validationResult(req);
  if (result.isEmpty()) return undefined;

  const details = result.array({ onlyFirstError: true }).map((error) => ({
    field: error.type === 'field' ? error.path : 'body',
    message: error.msg as unknown,
  }));

  return new HttpException(400, 'Validation failed', details);
}

/** Stops a route on validation errors; controllers select their own validated input. */
export const requireValidRequest: RequestHandler = (req, _res, next) =>
  next(requestValidationError(req));
