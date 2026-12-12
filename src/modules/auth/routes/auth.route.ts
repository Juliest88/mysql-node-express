import type { Express, RequestHandler } from 'express';

import { validate } from '../../users/middleware/validators/userValidator.middleware.ts';
import type { createAuthController } from '../controllers/auth.controller.ts';
import { validateLogin } from '../middleware/login.validator.ts';

interface AuthRouteOptions {
  controller: ReturnType<typeof createAuthController>;
  noStore: RequestHandler;
  loginLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
  logoutLimiter: RequestHandler;
}

/** Mount session endpoints at their existing public paths. */
export function mountAuthRoutes(
  app: Express,
  prefix: string,
  { controller, noStore, loginLimiter, refreshLimiter, logoutLimiter }: AuthRouteOptions,
): void {
  app.post(`${prefix}/login`, noStore, loginLimiter, validateLogin, validate, controller.login);
  app.post(`${prefix}/refresh`, noStore, refreshLimiter, controller.refresh);
  app.post(`${prefix}/logout`, noStore, logoutLimiter, controller.logout);
}
