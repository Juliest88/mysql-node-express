import type { UserRole } from '../constants/user-role.types.ts';
import { hasAnyRole } from '../models/user.model.ts';
import type { AuthUserRecord } from '../models/user.types.ts';
import type { TokenClaims } from '../services/auth.types.ts';
import HttpException from '../utils/HttpException.utils.ts';
import type {
  AuthDependencies,
  AuthMiddleware,
  RequireAuthMiddleware,
} from './auth.middleware.types.ts';

type AuthUser = AuthUserRecord;

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader: unknown): string | null {
  if (typeof authorizationHeader !== 'string') return null;
  return BEARER_PATTERN.exec(authorizationHeader.trim())?.[1] ?? null;
}

function parseUserId(payload: TokenClaims | null | undefined): number | null {
  const rawId = payload?.user_id ?? payload?.id ?? payload?.sub;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

async function verifyAccessToken(
  tokens: AuthDependencies['tokens'],
  token: string,
): Promise<TokenClaims> {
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
  payload: TokenClaims,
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

function validateTokenVersion(user: AuthUser, payload: TokenClaims): void {
  // Tokens from before auth-versioning are valid only until the first credential change.
  const issuedVersion = payload.av === undefined ? 1 : payload.av;
  if (user.auth_version !== issuedVersion) {
    throw new HttpException(401, 'Invalid token');
  }
}

function authorize(user: AuthUser, allowedRoles: UserRole[]): void {
  if (!hasAnyRole(user, allowedRoles)) {
    throw new HttpException(403, 'Forbidden');
  }
}

/**
 * Creates an Express authentication and role-authorization middleware factory.
 */
export function createAuth({ repository, tokens }: AuthDependencies): RequireAuthMiddleware {
  return function requireAuth(...roles: Array<UserRole | UserRole[]>): AuthMiddleware {
    const allowedRoles: UserRole[] = roles.flat();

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
