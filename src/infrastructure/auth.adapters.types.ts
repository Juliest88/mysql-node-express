import type { Algorithm, SignOptions } from 'jsonwebtoken';

export interface JwtOptions {
  secret: string;
  algorithm: Algorithm;
  expiresIn: SignOptions['expiresIn'];
}
