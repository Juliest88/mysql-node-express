import { hasAnyRole } from '../models/user.model.js';
import HttpException from '../utils/HttpException.utils.js';

/** @typedef {import('../constants/user-role.js').UserRole} UserRole */

/**
 * @typedef {object} AuthUser
 * @property {number} id
 * @property {UserRole} role
 * @property {number} auth_version
 */

/**
 * @typedef {object} TokenPayload
 * @property {number | string} [user_id]
 * @property {number | string} [id]
 * @property {number | string} [sub]
 * @property {number} [av]
 */

/**
 * @typedef {object} AuthDependencies
 * @property {{ findAuthUser: (id: number) => Promise<AuthUser | null> }} repository
 * @property {{ verify: (token: string) => TokenPayload | Promise<TokenPayload> }} tokens
 */

/** @typedef {import('express').Request & { currentUser?: AuthUser }} AuthenticatedRequest */

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

/**
 * @param {unknown} authorizationHeader
 * @returns {string | null}
 */
function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null;
  const match = BEARER_PATTERN.exec(authorizationHeader.trim());
  return match ? match[1] : null;
}

/**
 * @param {TokenPayload | null | undefined} payload
 * @returns {number | null}
 */
function parseUserId(payload) {
  const rawId = payload?.user_id ?? payload?.id ?? payload?.sub;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

/**
 * @param {AuthDependencies['tokens']} tokens
 * @param {string} token
 * @returns {Promise<TokenPayload>}
 */
async function verifyAccessToken(tokens, token) {
  try {
    return await tokens.verify(token);
  } catch (error) {
    const message =
      /** @type {{ name?: unknown } | null} */ (error)?.name === 'TokenExpiredError'
        ? 'Token expired'
        : 'Invalid token';
    throw new HttpException(401, message);
  }
}

/**
 * @param {AuthDependencies['repository']} repository
 * @param {TokenPayload} payload
 * @returns {Promise<AuthUser>}
 */
async function authenticateUser(repository, payload) {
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

/**
 * @param {AuthUser} user
 * @param {TokenPayload} payload
 */
function validateTokenVersion(user, payload) {
  // Tokens from before auth-versioning are valid only until the first credential change.
  const issuedVersion = payload.av === undefined ? 1 : payload.av;
  if (user.auth_version !== issuedVersion) {
    throw new HttpException(401, 'Invalid token');
  }
}

/**
 * @param {AuthUser} user
 * @param {string[]} allowedRoles
 */
function authorize(user, allowedRoles) {
  if (!hasAnyRole(user, allowedRoles)) {
    throw new HttpException(403, 'Forbidden');
  }
}

/**
 * Creates an Express authentication and role-authorization middleware factory.
 *
 * @param {AuthDependencies} dependencies
 */
export function createAuth({ repository, tokens }) {
  /**
   * @param {...Array<string|string[]>} roles
   * @returns {(req: AuthenticatedRequest, res: import('express').Response, next: import('express').NextFunction) => Promise<void>}
   */
  return function requireAuth(...roles) {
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
