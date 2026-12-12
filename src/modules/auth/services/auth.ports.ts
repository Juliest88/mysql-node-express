import type {
  AuthUserRecord,
  LoginInput,
  LoginResult,
  TokenClaims,
  UserCredentialsRecord,
} from './auth.types.ts';
import type { RefreshResponse } from './refresh-token.types.ts';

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

export interface CredentialReader {
  findCredentials(email: string): Promise<UserCredentialsRecord | null>;
}

export interface AuthUseCases {
  login(input: LoginInput): Promise<LoginResult>;
  refresh(token: string): Promise<RefreshResponse>;
  logout(token: string): Promise<void>;
}
