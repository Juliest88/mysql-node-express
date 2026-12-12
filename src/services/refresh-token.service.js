import { createHash, randomBytes } from 'node:crypto';

import HttpException from '../utils/HttpException.utils.js';

/** @typedef {import('./user.service.js').TokenSigner} TokenSigner */
/** @typedef {ReturnType<typeof import('../repositories/refresh-token.repository.js').createRefreshTokenRepository>} RefreshRepository */

const LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const generateToken = () => randomBytes(32).toString('base64url');

/** @param {string} token */
const hashToken = (token) => createHash('sha256').update(token).digest();

/** @param {{ repository: RefreshRepository, tokens: TokenSigner }} dependencies */
export function createRefreshTokenService({ repository, tokens }) {
  return {
    /** @param {number} userId @param {number} authVersion */
    async issue(userId, authVersion) {
      const token = generateToken();
      await repository.issue({
        hash: hashToken(token),
        family: randomBytes(16),
        userId,
        authVersion,
        lifetimeSeconds: LIFETIME_SECONDS,
      });
      return token;
    },

    /** @param {string} refreshToken */
    async refresh(refreshToken) {
      const replacement = generateToken();
      const session = await repository.rotate(hashToken(refreshToken), hashToken(replacement));
      if (!session) throw new HttpException(401, 'Invalid or expired refresh token');

      return {
        token: await tokens.sign(session.userId, session.authVersion),
        refresh_token: replacement,
      };
    },
  };
}
