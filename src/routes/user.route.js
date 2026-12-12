import { Router } from 'express';

import { USER_ROLE } from '../constants/user-role.js';
import {
  createUserSchema,
  updateUserSchema,
  validate,
  validateId,
  validateList,
  validateLogin,
  validateUsername,
} from '../middleware/validators/userValidator.middleware.js';

/** @typedef {import('express').RequestHandler} RequestHandler */
/** @typedef {import('../constants/user-role.js').UserRole} UserRole */

/**
 * @typedef {object} UserController
 * @property {RequestHandler} login
 * @property {RequestHandler} register
 * @property {RequestHandler} current
 * @property {RequestHandler} list
 * @property {RequestHandler} byId
 * @property {RequestHandler} byUsername
 * @property {RequestHandler} update
 * @property {RequestHandler} remove
 */

/**
 * @typedef {object} UserRouterDependencies
 * @property {UserController} controller
 * @property {(...roles: Array<UserRole | UserRole[]>) => RequestHandler} auth
 * @property {RequestHandler} loginLimiter
 * @property {RequestHandler} [registerLimiter]
 */

/**
 * Creates the Express router for user authentication, lookup, and admin management routes.
 *
 * @param {UserRouterDependencies} dependencies
 * @returns {Router}
 */
export function createUserRouter({
  controller,
  auth,
  loginLimiter,
  registerLimiter = loginLimiter,
}) {
  const router = Router({ mergeParams: true });

  const requireAuth = auth();
  const requireAdmin = auth(USER_ROLE.ADMIN);

  // Public authentication & onboarding routes
  router.post('/login', loginLimiter, validateLogin, validate, controller.login);
  router.post('/', registerLimiter, createUserSchema, validate, controller.register);

  // Authenticated static routes (defined before parameterized routes)
  router.get('/whoami', requireAuth, controller.current);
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
