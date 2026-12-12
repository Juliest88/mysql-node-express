import { createHash, randomBytes } from 'node:crypto';

import type { createRefreshTokenRepository } from '../repositories/refresh-token.repository.ts';
import HttpException from '../utils/HttpException.utils.ts';
import type { TokenSigner } from './user.service.ts';

export type { TokenSigner };

export type RefreshRepository = ReturnType<typeof createRefreshTokenRepository>;

const LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const generateToken = () => randomBytes(32).toString('base64url');

const hashToken = (token: string) => createHash('sha256').update(token).digest();

export function createRefreshTokenService({
  repository,
  tokens,
}: {
  repository: RefreshRepository;
  tokens: TokenSigner;
}) {
  return {
    async issue(userId: number, authVersion: number) {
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

    async refresh(refreshToken: string) {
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
