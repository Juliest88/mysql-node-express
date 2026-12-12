import type { AppPasswordHasher, AppTokenService, AppUserRepository } from './app.types.ts';
import { createObservability } from './middleware/observability.ts';
import { AuthService } from './services/auth.service.ts';
import type { RefreshSessions } from './services/refresh-token.ports.ts';
import { UserService } from './services/user.service.ts';

interface Dependencies {
  repository: AppUserRepository;
  passwords: AppPasswordHasher;
  tokens: AppTokenService;
  refreshSessions: RefreshSessions;
  logger?: Parameters<typeof createObservability>[0];
}

/** Build the use cases before handing the dependency graph to the HTTP adapter. */
export function composeApplication({
  repository,
  passwords,
  tokens,
  refreshSessions,
  logger = console,
}: Dependencies) {
  const observability = createObservability(logger);
  const { authMetrics } = observability;
  return {
    observability,
    users: new UserService({ repository, passwords, authMetrics }),
    authentication: new AuthService({
      repository,
      passwords,
      tokens,
      refreshSessions,
      authMetrics,
    }),
    sessionAuth: { repository, tokens },
  };
}
