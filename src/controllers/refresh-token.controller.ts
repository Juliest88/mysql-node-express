import type { RequestHandler } from 'express';

import type { RefreshSessions } from '../services/refresh-token.ports.ts';
import HttpException from '../utils/HttpException.utils.ts';

// 43 base64url characters (32 random bytes, unpadded)
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function parseRefreshToken(token: unknown): string {
  if (typeof token !== 'string' || !REFRESH_TOKEN_PATTERN.test(token)) {
    throw new HttpException(400, 'A valid refresh_token is required');
  }

  return token;
}

export function createRefreshController(service: Pick<RefreshSessions, 'refresh'>): RequestHandler {
  return async (req, res) => {
    const token = parseRefreshToken(req.body?.refresh_token);
    res.json(await service.refresh(token));
  };
}
