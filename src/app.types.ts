import type { RequestHandler } from 'express';

import type { AuthDependencies } from './modules/auth/middleware/auth.middleware.types.ts';
import type {
  AuthUseCases,
  AuthUserReader,
  CredentialReader,
  TokenSigner,
  TokenVerifier,
} from './modules/auth/services/auth.ports.ts';
import type { UserRepository, UserUseCases } from './modules/users/services/user.ports.ts';
import type { Observability } from './shared/middleware/observability/observability.types.ts';
import type { RedisClient } from './shared/middleware/rate-limit/rate-limit.ports.ts';
import type { PasswordHasher } from './shared/ports/password-hasher.ports.ts';

type AppLogger = Pick<Console, 'info' | 'warn' | 'error'>;

export type AppUserRepository = UserRepository & AuthUserReader & CredentialReader;

export type AppPasswordHasher = PasswordHasher;

export type AppTokenService = TokenSigner & TokenVerifier;

export interface CreateAppOptions {
  users: UserUseCases;
  authentication: AuthUseCases;
  sessionAuth: AuthDependencies;
  loginAccountKeySecret: string;
  observability: Observability;
  logger?: AppLogger;
  corsOrigins?: readonly string[];
  trustProxy?: boolean | number | string | readonly string[];
  enableDocs?: boolean;
  disableRateLimit?: boolean;
  checkHealth?: () => Promise<unknown>;
  metricsToken?: string;
  requestLimit?: number;
  redis?: RedisClient | null;
}

export interface ProbesOptions {
  observability: Observability;
  logger: NonNullable<CreateAppOptions['logger']>;
  metricsToken?: string;
  checkHealth?: () => Promise<unknown>;
}

export interface UserApiOptions extends Pick<
  CreateAppOptions,
  'users' | 'authentication' | 'sessionAuth'
> {
  loginLimiter: RequestHandler;
  loginAccountLimiter: RequestHandler;
  registerLimiter: RequestHandler;
  refreshLimiter: RequestHandler;
  logoutLimiter: RequestHandler;
  authenticatedLimiter: RequestHandler;
  logger: NonNullable<CreateAppOptions['logger']>;
}
