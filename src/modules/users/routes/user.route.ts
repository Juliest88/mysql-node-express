import type { RequestHandler } from 'express';
import { Router } from 'express';

import type { RequireAuthMiddleware } from '../../auth/middleware/auth.middleware.types.ts';
import { USER_ROLE } from '../constants/user-role.ts';
import type { UserController } from '../controllers/user.controller.types.ts';
import {
  changePasswordSchema,
  createUserSchema,
  updateProfileSchema,
  updateUserSchema,
  validate,
  validateId,
  validateList,
  validateUsername,
} from '../middleware/validators/userValidator.middleware.ts';

interface UserRouterDependencies {
  controller: UserController;
  auth: RequireAuthMiddleware;
  registerLimiter: RequestHandler;
}

/**
 * Creates the Express router for user authentication, lookup, and admin management routes.
 */
export function createUserRouter({
  controller,
  auth,
  registerLimiter,
}: UserRouterDependencies): Router {
  const router = Router({ mergeParams: true });

  const requireAuth = auth();
  const requireAdmin = auth(USER_ROLE.ADMIN);

  // Public authentication & onboarding routes
  router.post('/', registerLimiter, createUserSchema, validate, controller.register);

  // Authenticated static routes (defined before parameterized routes)
  router.get('/whoami', requireAuth, controller.current);
  router.patch('/me', requireAuth, updateProfileSchema, validate, controller.updateProfile);
  router.patch(
    '/me/password',
    requireAuth,
    changePasswordSchema,
    validate,
    controller.changePassword,
  );
  router.get('/', requireAdmin, validateList, validate, controller.list);

  // Authenticated lookup & admin mutation routes
  router.get('/id/:id', requireAdmin, validateId, validate, controller.byId);
  router.get(
    '/username/:username',
    requireAdmin,
    validateUsername,
    validate,
    controller.byUsername,
  );
  router.patch('/id/:id', requireAdmin, validateId, updateUserSchema, validate, controller.update);
  router.delete('/id/:id', requireAdmin, validateId, validate, controller.remove);

  return router;
}
