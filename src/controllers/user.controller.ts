import type { Response } from 'express';
import { matchedData } from 'express-validator';

import { PAGINATION } from '../config/pagination.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import type { AuthenticatedRequest } from '../middleware/auth.middleware.types.ts';
import type { ValidatedRequest } from '../middleware/validators/user-validator.types.ts';
import type { CreateUserInput, LoginInput, UpdateUserInput } from '../models/user.types.ts';
import type { UserUseCases } from '../services/user.ports.ts';
import type { UserPage } from '../services/user.types.ts';
import type { UserController } from './user.controller.types.ts';

// Route validators establish the body shape before calling these handlers.
function validatedBody<T extends object>(req: ValidatedRequest): T {
  return req.validatedBody as T;
}

/**
 * Creates HTTP handlers for user endpoints.
 */
export function createUserController(service: UserUseCases): UserController {
  return {
    async list(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { limit = PAGINATION.defaultLimit, after = PAGINATION.minAfter } = matchedData<
        Partial<UserPage>
      >(req, {
        locations: ['query'],
      });
      const users = await service.list({ limit, after });
      res.json(users);
    },

    async byId(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      const user = await service.byId(id);
      res.json(user);
    },

    async byUsername(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { username } = matchedData<{ username: string }>(req, { locations: ['params'] });
      const user = await service.byUsername(username);
      res.json(user);
    },

    current(req: AuthenticatedRequest, res: Response): void {
      res.json(toPublicUser(req.currentUser));
    },

    async register(req: AuthenticatedRequest, res: Response): Promise<void> {
      const user = await service.register(validatedBody<CreateUserInput>(req));
      res.status(201).json(user);
    },

    async update(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      const user = await service.update(id, validatedBody<UpdateUserInput>(req));
      res.json(user);
    },

    async remove(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      await service.remove(id);
      res.status(204).end();
    },

    async login(req: AuthenticatedRequest, res: Response): Promise<void> {
      const session = await service.login(validatedBody<LoginInput>(req));
      res.json(session);
    },
  };
}
