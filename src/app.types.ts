import type { RedisClient } from './middleware/rate-limit.types.ts';
import type {
  AuthUserReader,
  PasswordHasher,
  TokenSigner,
  TokenVerifier,
} from './services/auth.ports.ts';
import type { RefreshSessions } from './services/refresh-token.ports.ts';
import type { UserRepository } from './services/user.ports.ts';

type AppLogger = Pick<Console, 'info' | 'warn' | 'error'>;

export type AppUserRepository = UserRepository & AuthUserReader;

export type AppPasswordHasher = PasswordHasher;

export type AppTokenService = TokenSigner & TokenVerifier;

export interface CreateAppOptions {
  repository: AppUserRepository;
  passwords: AppPasswordHasher;
  tokens: AppTokenService;
  refreshSessions?: RefreshSessions;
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
