import type { RequestHandler } from 'express';

import type { createRefreshTokenService } from '../services/refresh-token.service.ts';
import HttpException from '../utils/HttpException.utils.ts';

export type RefreshService = ReturnType<typeof createRefreshTokenService>;

// 43 base64url characters (32 random bytes, unpadded)
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function parseRefreshToken(token: unknown): string {
  if (typeof token !== 'string' || !REFRESH_TOKEN_PATTERN.test(token)) {
    throw new HttpException(400, 'A valid refresh_token is required');
  }
  return token;
}

export function createRefreshController(service: RefreshService): RequestHandler {
  return async (req, res) => {
    const token = parseRefreshToken(req.body?.refresh_token);
    res.json(await service.refresh(token));
  };
}
