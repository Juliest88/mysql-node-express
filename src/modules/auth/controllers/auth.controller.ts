import type { RequestHandler } from 'express';
import { matchedData } from 'express-validator';

import HttpException from '../../../shared/utils/HttpException.utils.ts';
import type { AuthUseCases } from '../services/auth.ports.ts';
import type { LoginInput } from '../services/auth.types.ts';

const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function parseRefreshToken(token: unknown): string {
  if (typeof token !== 'string' || !REFRESH_TOKEN_PATTERN.test(token)) {
    throw new HttpException(400, 'A valid refresh_token is required');
  }
  return token;
}

export function createAuthController(service: AuthUseCases): {
  login: RequestHandler;
  refresh: RequestHandler;
  logout: RequestHandler;
} {
  return {
    async login(req, res) {
      const { email, password } = matchedData<LoginInput>(req, { locations: ['body'] });
      res.json(await service.login({ email, password }));
    },
    async refresh(req, res) {
      res.json(await service.refresh(parseRefreshToken(req.body?.refresh_token)));
    },
    async logout(req, res) {
      await service.logout(parseRefreshToken(req.body?.refresh_token));
      res.status(204).end();
    },
  };
}
