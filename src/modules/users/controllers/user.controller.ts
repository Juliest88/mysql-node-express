import type { Response } from 'express';
import { matchedData } from 'express-validator';

import HttpException from '../../../shared/utils/HttpException.utils.ts';
import type { AuthenticatedRequest } from '../../auth/middleware/auth.middleware.types.ts';
import { PAGINATION } from '../constants/pagination.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import type { ValidatedRequest } from '../middleware/validators/user-validator.types.ts';
import type {
  ChangePasswordInput,
  CreateUserInput,
  UpdateProfileInput,
  UpdateUserInput,
} from '../models/user.types.ts';
import type { UserUseCases } from '../services/user.ports.ts';
import type { UserPage } from '../services/user.types.ts';
import type { UserController } from './user.controller.types.ts';

// Route validators establish the body shape before calling these handlers.
function validatedBody<T extends object>(req: ValidatedRequest): T {
  return req.validatedBody as T;
}

function currentAccount(req: AuthenticatedRequest) {
  if (!req.currentUser) throw new HttpException(401, 'Authentication required');
  return req.currentUser;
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
      await service.register(validatedBody<CreateUserInput>(req));
      res.status(202).json({ message: 'Registration request accepted' });
    },

    async update(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      const user = await service.update(
        id,
        validatedBody<UpdateUserInput>(req),
        req.currentUser?.id,
      );
      res.json(user);
    },

    async updateProfile(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = currentAccount(req);
      const changes = matchedData<UpdateProfileInput>(req, { locations: ['body'] });
      res.json(await service.updateProfile(id, changes));
    },

    async changePassword(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id, auth_version } = currentAccount(req);
      const input = matchedData<ChangePasswordInput>(req, { locations: ['body'] });
      await service.changePassword(id, auth_version, input);
      res.status(204).end();
    },

    async remove(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      await service.remove(id, req.currentUser?.id);
      res.status(204).end();
    },
  };
}
