import { createApp as createHttpApp } from '../../src/app.ts';
import type {
  AppPasswordHasher,
  AppTokenService,
  AppUserRepository,
  CreateAppOptions as HttpAppOptions,
} from '../../src/app.types.ts';
import { composeApplication } from '../../src/composition.ts';
import type { RefreshSessions } from '../../src/modules/auth/services/refresh-token.ports.ts';

export interface CreateAppOptions extends Omit<
  HttpAppOptions,
  'users' | 'authentication' | 'sessionAuth' | 'observability' | 'loginAccountKeySecret'
> {
  repository: AppUserRepository;
  passwords: AppPasswordHasher;
  tokens: AppTokenService;
  refreshSessions?: RefreshSessions;
  loginAccountKeySecret?: string;
}

const fixtureRefreshSessions: RefreshSessions = {
  issue: async () => 'test-refresh-token',
  refresh: async () => {
    throw new Error('Configure a refresh fixture for this test');
  },
  revoke: async () => {
    throw new Error('Configure a logout fixture for this test');
  },
};

export function createApp({
  repository,
  passwords,
  tokens,
  refreshSessions = fixtureRefreshSessions,
  loginAccountKeySecret = 'test-login-account-key-secret',
  ...options
}: CreateAppOptions) {
  const services = composeApplication({
    repository,
    passwords,
    tokens,
    refreshSessions,
    logger: options.logger,
  });
  return createHttpApp({ ...services, loginAccountKeySecret, ...options });
}
