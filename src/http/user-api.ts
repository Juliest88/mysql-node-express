import type { Express } from 'express';

import type { UserApiOptions } from '../app.types.ts';
import { createAuthController } from '../modules/auth/controllers/auth.controller.ts';
import { createAuth } from '../modules/auth/middleware/auth.middleware.ts';
import { mountAuthRoutes } from '../modules/auth/routes/auth.route.ts';
import { createUserController } from '../modules/users/controllers/user.controller.ts';
import { createUserRouter } from '../modules/users/routes/user.route.ts';
import { USERS_PATH } from '../shared/constants/http.constants.ts';
import { noStore } from '../shared/middleware/no-store.ts';
import { observeRouterMount } from '../shared/middleware/observability/observability.middleware.ts';

/**
 * Wires up the user service, controller, and routes.
 */
export function mountUserApi(
  app: Express,
  {
    users,
    authentication,
    sessionAuth,
    loginLimiter,
    loginAccountLimiter,
    registerLimiter,
    refreshLimiter,
    logoutLimiter,
    authenticatedLimiter,
    logger,
  }: UserApiOptions,
): void {
  mountAuthRoutes(app, USERS_PATH, {
    controller: createAuthController(authentication),
    noStore,
    loginLimiter,
    loginAccountLimiter,
    refreshLimiter,
    logoutLimiter,
  });

  app.use(
    USERS_PATH,
    observeRouterMount(USERS_PATH),
    noStore,
    createUserRouter({
      controller: createUserController(users, logger),
      auth: createAuth(sessionAuth),
      registerLimiter,
      authenticatedLimiter,
    }),
  );
}
