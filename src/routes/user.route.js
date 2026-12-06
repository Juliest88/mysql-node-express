import { Router } from 'express';
import {
  createUserSchema,
  updateUserSchema,
  validateLogin,
  validateId,
  validateUsername,
  validateList,
  validate,
} from '../middleware/validators/userValidator.middleware.js';

const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createUserRouter({
  controller,
  auth,
  loginLimiter,
  registerLimiter = loginLimiter,
}) {
  const router = Router({ mergeParams: true });

  const requireAuth = auth();
  const requireAdmin = auth('Admin');

  // Public authentication & onboarding routes
  router.post('/login', loginLimiter, validateLogin, validate, asyncHandler(controller.login));
  router.post('/', registerLimiter, createUserSchema, validate, asyncHandler(controller.register));

  // Authenticated static routes (defined before parameterized routes)
  router.get('/whoami', requireAuth, asyncHandler(controller.current));
  router.get('/', requireAuth, validateList, validate, asyncHandler(controller.list));

  // Authenticated lookup & admin mutation routes
  router.get('/id/:id', requireAuth, validateId, validate, asyncHandler(controller.byId));
  router.get(
    '/username/:username',
    requireAuth,
    validateUsername,
    validate,
    asyncHandler(controller.byUsername),
  );
  router.patch(
    '/id/:id',
    requireAdmin,
    validateId,
    updateUserSchema,
    validate,
    asyncHandler(controller.update),
  );
  router.delete('/id/:id', requireAdmin, validateId, validate, asyncHandler(controller.remove));

  return router;
}
