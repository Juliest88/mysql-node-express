import type { AuthDependencies } from './middleware/auth.middleware.types.ts';
import type { Observability } from './middleware/observability.types.ts';
import type { RedisClient } from './middleware/rate-limit.types.ts';
import type {
  AuthUseCases,
  AuthUserReader,
  PasswordHasher,
  TokenSigner,
  TokenVerifier,
} from './services/auth.ports.ts';
import type { UserRepository, UserUseCases } from './services/user.ports.ts';

type AppLogger = Pick<Console, 'info' | 'warn' | 'error'>;

export type AppUserRepository = UserRepository & AuthUserReader;

export type AppPasswordHasher = PasswordHasher;

export type AppTokenService = TokenSigner & TokenVerifier;

export interface CreateAppOptions {
  users: UserUseCases;
  authentication: AuthUseCases;
  sessionAuth: AuthDependencies;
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
