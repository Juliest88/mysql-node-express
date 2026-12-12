import type { Algorithm, SignOptions } from 'jsonwebtoken';

export interface JwtOptions {
  secret: string;
  algorithm: Algorithm;
  expiresIn: SignOptions['expiresIn'];
  issuer?: string;
  audience?: string;
  /** Epoch milliseconds. Omit to reject all tokens without issuer and audience. */
  legacyAcceptUntil?: number;
}
