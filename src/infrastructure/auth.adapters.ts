import { randomBytes } from 'node:crypto';

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

import type { PasswordHasher, TokenSigner, TokenVerifier } from '../services/auth.ports.ts';
import type { TokenClaims } from '../services/auth.types.ts';
import type { JwtOptions } from './auth.adapters.types.ts';

/**
 * Creates a bcrypt password hashing and constant-time comparison service.
 */
export async function createPasswordService(rounds: number): Promise<PasswordHasher> {
  // Compared against when there is no stored hash, to keep login timing uniform.
  const dummyHash = await bcrypt.hash(randomBytes(32).toString('hex'), rounds);

  return {
    hash: (password: string): Promise<string> => bcrypt.hash(password, rounds),

    compare: (password: string, hash: string | undefined): Promise<boolean> =>
      bcrypt.compare(password, hash ?? dummyHash),
  };
}

/**
 * Creates a JWT signing and verification service.
 */
export function createTokenService({
  secret,
  algorithm,
  expiresIn,
}: JwtOptions): TokenSigner & TokenVerifier {
  return {
    sign(id: number, authVersion?: number): string {
      const subject = String(id);
      return jwt.sign(
        { sub: subject, user_id: subject, ...(authVersion !== undefined && { av: authVersion }) },
        secret,
        { algorithm, expiresIn },
      );
    },

    verify(token: string): TokenClaims {
      return jwt.verify(token, secret, { algorithms: [algorithm] }) as TokenClaims;
    },
  };
}
