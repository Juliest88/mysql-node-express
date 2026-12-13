import type { RequestHandler } from 'express';
import { body, validationResult } from 'express-validator';

import HttpException from '../../../shared/utils/http-exception.utils.ts';
import { REFRESH_TOKEN_PATTERN } from '../constants/refresh-token-format.constants.ts';

export const validateRefreshToken: RequestHandler[] = [
  body('refresh_token')
    .custom((token: unknown) => typeof token === 'string' && REFRESH_TOKEN_PATTERN.test(token))
    .hide(),
  (req, _res, next) => {
    if (validationResult(req).isEmpty()) {
      next();
      return;
    }

    next(new HttpException(400, 'A valid refresh_token is required'));
  },
];
