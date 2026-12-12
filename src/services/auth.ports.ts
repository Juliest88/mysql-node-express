import type { AuthUserRecord, LoginInput, UserCredentialsRecord } from '../models/user.types.ts';
import type { TokenClaims } from './auth.types.ts';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  compare(password: string, hash: string | undefined): Promise<boolean>;
}

export interface AuthUserReader {
  findAuthUser(id: number): Promise<AuthUserRecord | null>;
}

export interface TokenSigner {
  sign(userId: number, authVersion?: number): string | Promise<string>;
}

export interface TokenVerifier {
  verify(token: string): TokenClaims | Promise<TokenClaims>;
}

import type { RefreshResponse } from './refresh-token.types.ts';
import type { LoginResult } from './user.types.ts';

export interface CredentialReader {
  findCredentials(email: string): Promise<UserCredentialsRecord | null>;
}

export interface AuthUseCases {
  login(input: LoginInput): Promise<LoginResult>;
  refresh(token: string): Promise<RefreshResponse>;
  logout(token: string): Promise<void>;
}
