import type { Express, RequestHandler } from 'express';

import type { createAuthController } from '../controllers/auth.controller.ts';
import { validateLogin } from '../middleware/login.validator.ts';
import { validateRefreshToken } from '../middleware/refresh-token.validator.ts';

interface AuthRouteOptions {
  controller: ReturnType<typeof createAuthController>;
  noStore: RequestHandler;
  loginLimiter: RequestHandler;
  loginAccountLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
  logoutLimiter: RequestHandler;
}

/** Mount session endpoints at their existing public paths. */
export function mountAuthRoutes(
  app: Express,
  prefix: string,
  {
    controller,
    noStore,
    loginLimiter,
    loginAccountLimiter,
    refreshLimiter,
    logoutLimiter,
  }: AuthRouteOptions,
): void {
  app.post(
    `${prefix}/login`,
    noStore,
    loginLimiter,
    ...validateLogin,
    loginAccountLimiter,
    controller.login,
  );
  app.post(`${prefix}/refresh`, noStore, refreshLimiter, validateRefreshToken, controller.refresh);
  app.post(`${prefix}/logout`, noStore, logoutLimiter, validateRefreshToken, controller.logout);
}
