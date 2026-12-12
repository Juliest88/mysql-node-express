import type { Request, Response } from 'express';
import { matchedData } from 'express-validator';

import { PAGINATION } from '../config/pagination.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import type { ValidatedRequest } from '../middleware/validators/userValidator.middleware.ts';
import type {
  AuthUserRecord,
  CreateUserInput,
  LoginInput,
  UpdateUserInput,
} from '../models/user.model.ts';
import type { createUserService } from '../services/user.service.ts';

type UserRequest = Request & { currentUser?: AuthUserRecord };
type UserService = ReturnType<typeof createUserService>;

// Route validators establish the body shape before calling these handlers.
function validatedBody<T extends object>(req: ValidatedRequest): T {
  return req.validatedBody as T;
}

/**
 * Creates HTTP handlers for user endpoints.
 *
 */
export function createUserController(service: UserService) {
  return {
    async list(req: UserRequest, res: Response): Promise<void> {
      const { limit = PAGINATION.defaultLimit, after = PAGINATION.minAfter } = matchedData(req, {
        locations: ['query'],
      });
      const users = await service.list({ limit, after });
      res.json(users);
    },

    async byId(req: UserRequest, res: Response): Promise<void> {
      const user = await service.byId(req.params.id as string | number);
      res.json(user);
    },

    async byUsername(req: UserRequest, res: Response): Promise<void> {
      const user = await service.byUsername(req.params.username as string);
      res.json(user);
    },

    current(req: UserRequest, res: Response): void {
      res.json(toPublicUser(req.currentUser));
    },

    async register(req: UserRequest, res: Response): Promise<void> {
      const user = await service.register(validatedBody<CreateUserInput>(req));
      res.status(201).json(user);
    },

    async update(req: UserRequest, res: Response): Promise<void> {
      const user = await service.update(
        req.params.id as string | number,
        validatedBody<UpdateUserInput>(req),
      );
      res.json(user);
    },

    async remove(req: UserRequest, res: Response): Promise<void> {
      await service.remove(req.params.id as string | number);
      res.status(204).end();
    },

    async login(req: UserRequest, res: Response): Promise<void> {
      const session = await service.login(validatedBody<LoginInput>(req));
      res.json(session);
    },
  };
}
