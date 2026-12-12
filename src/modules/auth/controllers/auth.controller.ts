import type { RequestHandler } from 'express';
import { matchedData } from 'express-validator';

import type { AuthUseCases } from '../services/auth.ports.ts';
import type { LoginInput } from '../services/auth.types.ts';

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
      const { refresh_token } = matchedData<{ refresh_token: string }>(req, {
        locations: ['body'],
      });
      res.json(await service.refresh(refresh_token));
    },
    async logout(req, res) {
      const { refresh_token } = matchedData<{ refresh_token: string }>(req, {
        locations: ['body'],
      });
      await service.logout(refresh_token);
      res.status(204).end();
    },
  };
}
