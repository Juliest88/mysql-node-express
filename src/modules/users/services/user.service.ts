import { DomainError } from '../../../shared/models/domain-error.ts';
import type { AuthMetrics } from '../../../shared/ports/auth-metrics.ports.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.ports.ts';
import { USER_ROLE } from '../constants/user-role.constants.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import { USER_PROFILE_FIELDS } from '../models/user.model.ts';
import type {
  ChangePasswordInput,
  CreateUserInput,
  PublicUser,
  UpdateProfileInput,
  UpdateUserInput,
} from '../models/user.types.ts';
import type { UserRepository, UserUseCases } from './user.ports.ts';
import type { UserId, UserPage } from './user.types.ts';

interface UserServiceDependencies {
  repository: UserRepository;
  passwords: PasswordHasher;
  authMetrics?: AuthMetrics;
}

function assertFound<T>(result: T | null | false): T {
  if (!result) {
    throw new DomainError('USER_NOT_FOUND', 'User not found');
  }
  return result;
}

function omitUndefined<T extends object>(object: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(object).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

function requireActorId(actorId: UserId): void {
  if (!Number.isSafeInteger(actorId) || actorId < 1) {
    throw new TypeError('Administration requires a valid actor ID');
  }
}

/** Coordinates user use cases using injected persistence and authentication ports. */
export class UserService implements UserUseCases {
  readonly #deps: UserServiceDependencies;

  constructor(dependencies: UserServiceDependencies) {
    this.#deps = dependencies;
  }

  async #buildUpdates({ password, ...fields }: UpdateUserInput): Promise<UpdateUserInput> {
    const updates: UpdateUserInput = omitUndefined(fields);
    if (password !== undefined) {
      updates.password = await this.#deps.passwords.hash(password);
    }
    return updates;
  }

  async list(options: UserPage): Promise<PublicUser[]> {
    const users = await this.#deps.repository.list(options);
    return users.map((user) => toPublicUser(user));
  }

  async byId(id: UserId): Promise<PublicUser> {
    return toPublicUser(assertFound(await this.#deps.repository.findById(id)));
  }

  async byUsername(username: string): Promise<PublicUser> {
    return toPublicUser(assertFound(await this.#deps.repository.findByUsername(username)));
  }

  async register({
    username,
    first_name,
    last_name,
    email,
    age,
    password,
  }: CreateUserInput): Promise<void> {
    const { repository, passwords, authMetrics } = this.#deps;
    // Hash before the insert for both new and duplicate submissions.
    const passwordHash = await passwords.hash(password);
    try {
      // Use an explicit allowlist; never accept a client-supplied role.
      await repository.create({
        username,
        first_name,
        last_name,
        email,
        age,
        password: passwordHash,
      });
    } catch (error) {
      if (error instanceof DomainError && error.code === 'USER_CONFLICT') return;
      throw error;
    }
    authMetrics?.registered();
  }

  async adminUpdate(
    actorId: UserId,
    id: UserId,
    changes: UpdateUserInput,
    requestId?: string,
  ): Promise<PublicUser> {
    requireActorId(actorId);
    if (actorId === id && changes.role === USER_ROLE.MEMBER) {
      throw new DomainError('SELF_ADMIN_CHANGE', 'Administrators cannot demote themselves');
    }

    return this.#persistUpdates(id, await this.#buildUpdates(changes), actorId, requestId);
  }

  async #persistUpdates(
    id: UserId,
    updates: UpdateUserInput,
    actorId?: UserId,
    requestId?: string,
  ): Promise<PublicUser> {
    if (Object.keys(updates).length === 0) {
      throw new DomainError('INVALID_USER_UPDATE', 'No update fields provided');
    }

    assertFound(await this.#deps.repository.update(id, updates, actorId, requestId));
    return this.byId(id);
  }

  async updateProfile(id: UserId, changes: UpdateProfileInput): Promise<PublicUser> {
    // Keep the self-service allowlist enforced outside the HTTP adapter, too.
    const updates: UpdateProfileInput = {};
    for (const field of USER_PROFILE_FIELDS) {
      if (!Object.hasOwn(changes, field)) continue;
      const value = changes[field];
      if (value !== undefined) Object.assign(updates, { [field]: value });
    }
    return this.#persistUpdates(id, updates);
  }

  async changePassword(
    id: UserId,
    version: number,
    input: ChangePasswordInput,
    requestId?: string,
  ): Promise<void> {
    const { repository, passwords } = this.#deps;
    const snapshot = await repository.findPasswordById(id);
    if (
      snapshot?.auth_version !== version ||
      !(await passwords.compare(input.current_password, snapshot.password))
    ) {
      throw new DomainError('INVALID_CREDENTIALS', 'Invalid credentials');
    }

    const hash = await passwords.hash(input.password);
    if (!(await repository.replacePassword(id, version, hash, requestId))) {
      throw new DomainError('INVALID_CREDENTIALS', 'Invalid credentials');
    }
  }

  async adminRemove(actorId: UserId, id: UserId, requestId?: string): Promise<void> {
    requireActorId(actorId);
    if (actorId === id) {
      throw new DomainError('SELF_ADMIN_CHANGE', 'Administrators cannot delete themselves');
    }

    assertFound(await this.#deps.repository.delete(id, actorId, requestId));
  }
}
