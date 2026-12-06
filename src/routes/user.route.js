import { Router } from 'express';
import { createUserSchema, updateUserSchema, validateLogin, validateId, validateUsername, validateList, validate } from '../middleware/validators/userValidator.middleware.js';

export function createUserRouter({ controller, auth, loginLimiter }) {
  const router = Router();
  router.get('/', auth(), validateList, validate, controller.list);
  router.get('/id/:id', auth(), validateId, validate, controller.byId);
  router.get('/username/:username', auth(), validateUsername, validate, controller.byUsername);
  router.get('/whoami', auth(), controller.current);
  router.post('/', loginLimiter, createUserSchema, validate, controller.register);
  router.patch('/id/:id', auth('Admin'), validateId, updateUserSchema, validate, controller.update);
  router.delete('/id/:id', auth('Admin'), validateId, validate, controller.remove);
  router.post('/login', loginLimiter, validateLogin, validate, controller.login);
  return router;
}
