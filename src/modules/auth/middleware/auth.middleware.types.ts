import type { NextFunction, Request, Response } from 'express';

import type { UserRole } from '../../users/constants/user-role.types.ts';
import type { AuthUserReader, TokenVerifier } from '../services/auth.ports.ts';
import type { AuthUserRecord } from '../services/auth.types.ts';

export interface AuthDependencies {
  repository: AuthUserReader;
  tokens: TokenVerifier;
}

export type AuthenticatedRequest = Request & { currentUser?: AuthUserRecord };

export type AuthMiddleware = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => Promise<void>;

export type RequireAuthMiddleware = (...roles: Array<UserRole | UserRole[]>) => AuthMiddleware;
