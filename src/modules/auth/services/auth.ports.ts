import type { AuthMetrics } from '../../../shared/ports/auth-metrics.ports.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.ports.ts';
import type {
  AuthUserRecord,
  LoginInput,
  LoginResult,
  TokenClaims,
  UserCredentialsRecord,
} from './auth.types.ts';
import type { RefreshSessions } from './refresh-token.ports.ts';
import type { RefreshResponse } from './refresh-token.types.ts';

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

export interface AuthServiceDependencies {
  repository: CredentialReader;
  passwords: PasswordHasher;
  tokens: TokenSigner;
  refreshSessions: RefreshSessions;
  authMetrics?: Pick<AuthMetrics, 'loginSucceeded' | 'loginRejected'>;
}
