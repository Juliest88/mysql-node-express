import type { NextFunction, Request, Response } from 'express';

import type { UserRole } from '../constants/user-role.ts';
import type { AuthUserRecord } from '../models/user.model.ts';
import { hasAnyRole } from '../models/user.model.ts';
import HttpException from '../utils/HttpException.utils.ts';

type AuthUser = AuthUserRecord;

export interface TokenPayload {
  user_id?: number | string;
  id?: number | string;
  sub?: number | string;
  av?: number;
}

export interface AuthDependencies {
  repository: { findAuthUser: (id: number) => Promise<AuthUserRecord | null> };
  tokens: { verify: (token: string) => TokenPayload | Promise<TokenPayload> };
}

export type AuthenticatedRequest = Request & { currentUser?: AuthUser };

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string') return null;
  const match = BEARER_PATTERN.exec(authorizationHeader.trim());
  return match ? match[1] : null;
}

function parseUserId(payload: TokenPayload | null | undefined): number | null {
  const rawId = payload?.user_id ?? payload?.id ?? payload?.sub;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

async function verifyAccessToken(
  tokens: AuthDependencies['tokens'],
  token: string,
): Promise<TokenPayload> {
  try {
    return await tokens.verify(token);
  } catch (error) {
    const message =
      (error as { name?: unknown } | null)?.name === 'TokenExpiredError'
        ? 'Token expired'
        : 'Invalid token';
    throw new HttpException(401, message);
  }
}

async function authenticateUser(
  repository: AuthDependencies['repository'],
  payload: TokenPayload,
): Promise<AuthUser> {
  const userId = parseUserId(payload);
  if (!userId) {
    throw new HttpException(401, 'Invalid token');
  }

  const user = await repository.findAuthUser(userId);
  if (!user) {
    throw new HttpException(401, 'Authentication required');
  }

  return user;
}

function validateTokenVersion(user: AuthUser, payload: TokenPayload) {
  // Tokens from before auth-versioning are valid only until the first credential change.
  const issuedVersion = payload.av === undefined ? 1 : payload.av;
  if (user.auth_version !== issuedVersion) {
    throw new HttpException(401, 'Invalid token');
  }
}

function authorize(user: AuthUser, allowedRoles: string[]) {
  if (!hasAnyRole(user, allowedRoles)) {
    throw new HttpException(403, 'Forbidden');
  }
}

/**
 * Creates an Express authentication and role-authorization middleware factory.
 *
 */
export function createAuth({ repository, tokens }: AuthDependencies) {
  return function requireAuth(
    ...roles: Array<UserRole | UserRole[]>
  ): (req: AuthenticatedRequest, res: Response, next: NextFunction) => Promise<void> {
    const allowedRoles = roles.flat();

    return async function authMiddleware(req, _res, next) {
      try {
        const token = extractBearerToken(req.headers.authorization);
        if (!token) {
          throw new HttpException(401, 'Authentication required');
        }

        const payload = await verifyAccessToken(tokens, token);
        const user = await authenticateUser(repository, payload);
        validateTokenVersion(user, payload);
        authorize(user, allowedRoles);

        req.currentUser = user;
        next();
      } catch (error) {
        next(error);
      }
    };
  };
}
