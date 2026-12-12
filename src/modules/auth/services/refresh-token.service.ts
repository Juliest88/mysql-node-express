import { createHash, randomBytes } from 'node:crypto';

import { DomainError } from '../../../shared/models/domain-error.ts';
import { REFRESH_TOKEN_BYTES } from '../constants/refresh-token-format.ts';
import type { TokenSigner } from './auth.ports.ts';
import type { RefreshRepository, RefreshSessions } from './refresh-token.ports.ts';
import type { RefreshResponse } from './refresh-token.types.ts';

interface RefreshTokenServiceDependencies {
  repository: RefreshRepository;
  tokens: TokenSigner;
}

const LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const generateToken = (): string => randomBytes(REFRESH_TOKEN_BYTES).toString('base64url');

const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

/** Issues and rotates refresh sessions without depending on SQL or Express. */
export class RefreshTokenService implements RefreshSessions {
  readonly #repository: RefreshRepository;
  readonly #tokens: TokenSigner;

  constructor({ repository, tokens }: RefreshTokenServiceDependencies) {
    this.#repository = repository;
    this.#tokens = tokens;
  }

  async issue(userId: number, authVersion: number): Promise<string> {
    const token = generateToken();
    await this.#repository.issue({
      hash: hashToken(token),
      family: randomBytes(16),
      userId,
      authVersion,
      lifetimeSeconds: LIFETIME_SECONDS,
    });
    return token;
  }

  revoke(refreshToken: string): Promise<void> {
    return this.#repository.revoke(hashToken(refreshToken));
  }

  async refresh(refreshToken: string): Promise<RefreshResponse> {
    const replacement = generateToken();
    const session = await this.#repository.rotate(hashToken(refreshToken), hashToken(replacement));
    if (!session)
      throw new DomainError('INVALID_REFRESH_TOKEN', 'Invalid or expired refresh token');

    return {
      token: await this.#tokens.sign(session.userId, session.authVersion),
      refresh_token: replacement,
    };
  }
}
