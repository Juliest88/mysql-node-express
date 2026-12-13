import type { RequestHandler } from 'express';
import { Router } from 'express';

import { requireValidRequest } from '../../../shared/middleware/request-validation.ts';
import type { RequireAuthMiddleware } from '../../auth/middleware/auth.middleware.types.ts';
import { USER_ROLE } from '../constants/user-role.constants.ts';
import type { UserController } from '../controllers/user.controller.types.ts';
import {
  changePasswordSchema,
  createUserSchema,
  updateProfileSchema,
  updateUserSchema,
  validateId,
  validateList,
  validateUsername,
} from '../middleware/validators/user-validator.middleware.ts';

interface UserRouterDependencies {
  controller: UserController;
  auth: RequireAuthMiddleware;
  registerLimiter: RequestHandler;
  authenticatedLimiter: RequestHandler;
}

/**
 * Creates the Express router for user authentication, lookup, and admin management routes.
 */
export function createUserRouter({
  controller,
  auth,
  registerLimiter,
  authenticatedLimiter,
}: UserRouterDependencies): Router {
  const router = Router({ mergeParams: true });

  const requireAuth = [auth(), authenticatedLimiter];
  const requireAdmin = [auth(USER_ROLE.ADMIN), authenticatedLimiter];

  // Public authentication & onboarding routes
  router.post('/', registerLimiter, createUserSchema, requireValidRequest, controller.register);

  // Authenticated static routes (defined before parameterized routes)
  router.get('/whoami', requireAuth, controller.current);
  router.patch(
    '/me',
    requireAuth,
    updateProfileSchema,
    requireValidRequest,
    controller.updateProfile,
  );
  router.patch(
    '/me/password',
    requireAuth,
    changePasswordSchema,
    requireValidRequest,
    controller.changePassword,
  );
  router.get('/', requireAdmin, validateList, requireValidRequest, controller.list);

  // Authenticated lookup & admin mutation routes
  router.get('/id/:id', requireAdmin, validateId, requireValidRequest, controller.byId);
  router.get(
    '/username/:username',
    requireAdmin,
    validateUsername,
    requireValidRequest,
    controller.byUsername,
  );
  router.patch(
    '/id/:id',
    requireAdmin,
    validateId,
    updateUserSchema,
    requireValidRequest,
    controller.update,
  );
  router.delete('/id/:id', requireAdmin, validateId, requireValidRequest, controller.remove);

  return router;
}
