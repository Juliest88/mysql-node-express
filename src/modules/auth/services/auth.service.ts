import { DomainError } from '../../../shared/models/domain-error.ts';
import type { AuthMetrics } from '../../../shared/ports/auth-metrics.port.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.port.ts';
import { toUserSession } from '../dtos/auth.dto.ts';
import type { AuthUseCases, CredentialReader, TokenSigner } from './auth.ports.ts';
import type { LoginInput, LoginResult } from './auth.types.ts';
import type { RefreshSessions } from './refresh-token.ports.ts';

interface AuthServiceDependencies {
  repository: CredentialReader;
  passwords: PasswordHasher;
  tokens: TokenSigner;
  refreshSessions: RefreshSessions;
  authMetrics?: Pick<AuthMetrics, 'loginSucceeded' | 'loginRejected'>;
}

export class AuthService implements AuthUseCases {
  readonly #deps: AuthServiceDependencies;

  constructor(dependencies: AuthServiceDependencies) {
    this.#deps = dependencies;
  }

  async login({ email, password }: LoginInput): Promise<LoginResult> {
    const { repository, passwords, tokens, refreshSessions, authMetrics } = this.#deps;
    const user = await repository.findCredentials(email);
    // Compare even when there is no user to keep password work consistent.
    const isPasswordValid = await passwords.compare(password, user?.password);
    if (!user || !isPasswordValid) {
      authMetrics?.loginRejected();
      throw new DomainError('INVALID_CREDENTIALS', 'Invalid credentials');
    }

    const token = await tokens.sign(user.id, user.auth_version);
    const refresh_token = await refreshSessions.issue(user.id, user.auth_version);
    authMetrics?.loginSucceeded();
    return { ...toUserSession(user, token), refresh_token };
  }

  refresh(token: string) {
    return this.#deps.refreshSessions.refresh(token);
  }

  logout(token: string): Promise<void> {
    return this.#deps.refreshSessions.revoke(token);
  }
}
