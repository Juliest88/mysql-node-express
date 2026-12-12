import type { Response } from 'express';

import type { AuthenticatedRequest } from '../../auth/middleware/auth.middleware.types.ts';

export interface UserController {
  list(req: AuthenticatedRequest, res: Response): Promise<void>;
  byId(req: AuthenticatedRequest, res: Response): Promise<void>;
  byUsername(req: AuthenticatedRequest, res: Response): Promise<void>;
  current(req: AuthenticatedRequest, res: Response): void;
  register(req: AuthenticatedRequest, res: Response): Promise<void>;
  update(req: AuthenticatedRequest, res: Response): Promise<void>;
  updateProfile(req: AuthenticatedRequest, res: Response): Promise<void>;
  changePassword(req: AuthenticatedRequest, res: Response): Promise<void>;
  remove(req: AuthenticatedRequest, res: Response): Promise<void>;
}
