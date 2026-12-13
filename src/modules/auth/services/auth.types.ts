import type { AuthMetrics } from '../../../shared/ports/auth-metrics.port.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.port.ts';
import type { PublicUser } from '../../users/models/user.types.ts';
import type { CredentialReader, TokenSigner } from './auth.ports.ts';
import type { RefreshSessions } from './refresh-token.ports.ts';

export interface TokenClaims {
  user_id?: number | string;
  id?: number | string;
  sub?: number | string;
  av?: number;
}

export type AuthUserRecord = PublicUser & { auth_version: number };

export type UserCredentialsRecord = AuthUserRecord & { password: string };

export interface LoginInput {
  email: string;
  password: string;
}

export type UserSession = PublicUser & { token: string };

export type LoginResult = UserSession & { refresh_token: string };

export interface AuthServiceDependencies {
  repository: CredentialReader;
  passwords: PasswordHasher;
  tokens: TokenSigner;
  refreshSessions: RefreshSessions;
  authMetrics?: Pick<AuthMetrics, 'loginSucceeded' | 'loginRejected'>;
}
