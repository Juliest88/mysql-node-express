import type { Request, Response } from 'express';
import { matchedData } from 'express-validator';

import HttpException from '../../../shared/utils/http-exception.utils.ts';
import type { AuthenticatedRequest } from '../../auth/middleware/auth.middleware.types.ts';
import { PAGINATION } from '../constants/pagination.constants.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import type {
  ChangePasswordInput,
  CreateUserInput,
  UpdateProfileInput,
  UpdateUserInput,
} from '../models/user.types.ts';
import type { UserUseCases } from '../services/user.ports.ts';
import type { UserId, UserPage } from '../services/user.types.ts';
import type { UserController } from './user.controller.types.ts';

function matchedUserBody<T extends object>(req: Request) {
  // express-validator reports body() under the empty key. Never pass the whole body or confirmation.
  const {
    '': _body,
    confirm_password: _confirmation,
    ...input
  } = matchedData<T & { ''?: unknown; confirm_password?: string }>(req, { locations: ['body'] });
  return input;
}

function currentAccount(req: AuthenticatedRequest) {
  if (!req.currentUser) throw new HttpException(401, 'Authentication required');
  return req.currentUser;
}

function requestIdOf(res: Response): string | undefined {
  const requestId = res.getHeader('X-Request-ID');
  return typeof requestId === 'string' ? requestId : undefined;
}

type SecurityAudit = {
  event: 'admin.user.updated' | 'admin.user.deleted' | 'user.password.changed';
  actorId: UserId;
  targetId: UserId;
  fields?: string[];
};

/**
 * Creates HTTP handlers for user endpoints.
 */
export function createUserController(
  service: UserUseCases,
  logger: Pick<Console, 'info'> = console,
): UserController {
  function logAudit(res: Response, audit: SecurityAudit): void {
    logger.info('Security audit', { ...audit, requestId: requestIdOf(res) });
  }

  return {
    async list(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { limit = PAGINATION.defaultLimit, after = PAGINATION.minAfter } = matchedData<
        Partial<UserPage>
      >(req, {
        locations: ['query'],
      });
      // Read one extra row so the next-page link is exact without a COUNT query.
      const users = await service.list({ limit: limit + 1, after });
      const page = users.slice(0, limit);
      if (users.length > limit) {
        res.links({ next: `?limit=${limit}&after=${page[limit - 1]!.id}` });
      }
      res.json(page);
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
      await service.register(matchedUserBody<CreateUserInput>(req));
      res.status(202).json({ message: 'Registration request accepted' });
    },

    async update(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      const { id: actorId } = currentAccount(req);
      const changes = matchedUserBody<UpdateUserInput>(req);
      const user = await service.adminUpdate(actorId, id, changes, requestIdOf(res));
      logAudit(res, {
        event: 'admin.user.updated',
        actorId,
        targetId: id,
        fields: Object.keys(changes),
      });
      res.json(user);
    },

    async updateProfile(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = currentAccount(req);
      const changes = matchedUserBody<UpdateProfileInput>(req);
      res.json(await service.updateProfile(id, changes));
    },

    async changePassword(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id, auth_version } = currentAccount(req);
      const input = matchedUserBody<ChangePasswordInput>(req);
      await service.changePassword(id, auth_version, input, requestIdOf(res));
      logAudit(res, {
        event: 'user.password.changed',
        actorId: id,
        targetId: id,
      });
      res.status(204).end();
    },

    async remove(req: AuthenticatedRequest, res: Response): Promise<void> {
      const { id } = matchedData<{ id: number }>(req, { locations: ['params'] });
      const { id: actorId } = currentAccount(req);
      await service.adminRemove(actorId, id, requestIdOf(res));
      logAudit(res, {
        event: 'admin.user.deleted',
        actorId,
        targetId: id,
      });
      res.status(204).end();
    },
  };
}
