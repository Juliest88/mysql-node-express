import { hasAnyRole } from '../models/user.model.js';
import HttpException from '../utils/HttpException.utils.js';

const BEARER_PATTERN = /^Bearer\s+(\S+)$/i;

function extractBearerToken(authorizationHeader) {
  if (typeof authorizationHeader !== 'string') return null;
  const match = BEARER_PATTERN.exec(authorizationHeader.trim());
  return match ? match[1] : null;
}

function parseUserId(payload) {
  const rawId = payload?.user_id ?? payload?.id ?? payload?.sub;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id >= 1 ? id : null;
}

export function createAuth({ repository, tokens }) {
  return function requireAuth(...roles) {
    const allowedRoles = roles.flat();

    return async function authMiddleware(req, _res, next) {
      try {
        const token = extractBearerToken(req.headers.authorization);
        if (!token) {
          throw new HttpException(401, 'Authentication required');
        }

        let payload;
        try {
          payload = await tokens.verify(token);
        } catch (error) {
          const message = error?.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token';
          throw new HttpException(401, message);
        }

        const userId = parseUserId(payload);
        if (!userId) {
          throw new HttpException(401, 'Invalid token');
        }

        const user = await repository.findAuthUser(userId);
        if (!user) {
          throw new HttpException(401, 'Authentication required');
        }

        // Tokens from before auth-versioning are valid only until the first credential change.
        const issuedVersion = payload.av === undefined ? 1 : payload.av;
        if (user.auth_version !== issuedVersion) {
          throw new HttpException(401, 'Invalid token');
        }

        if (!hasAnyRole(user, allowedRoles)) {
          throw new HttpException(403, 'Forbidden');
        }

        req.currentUser = user;
        next();
      } catch (error) {
        next(error);
      }
    };
  };
}
