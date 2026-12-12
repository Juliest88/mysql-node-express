import { DomainError } from '../../../shared/models/domain-error.ts';
import type { AuthMetrics } from '../../../shared/ports/auth-metrics.port.ts';
import type { PasswordHasher } from '../../../shared/ports/password-hasher.port.ts';
import { USER_ROLE } from '../constants/user-role.ts';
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
import type { UserChanges, UserId, UserPage } from './user.types.ts';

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

/** Coordinates user use cases using injected persistence and authentication ports. */
export class UserService implements UserUseCases {
  readonly #deps: UserServiceDependencies;

  constructor(dependencies: UserServiceDependencies) {
    this.#deps = dependencies;
  }

  // confirm_password is validated upstream and must never be persisted.
  async #buildUpdates({
    confirm_password: _ignored,
    password,
    ...fields
  }: UserChanges): Promise<UpdateUserInput> {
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

  async update(id: UserId, changes: UserChanges, actorId?: UserId): Promise<PublicUser> {
    if (actorId === id && changes.role === USER_ROLE.MEMBER) {
      throw new DomainError('SELF_ADMIN_CHANGE', 'Administrators cannot demote themselves');
    }

    const updates = await this.#buildUpdates(changes);

    if (Object.keys(updates).length === 0) {
      throw new DomainError('INVALID_USER_UPDATE', 'No update fields provided');
    }

    assertFound(await this.#deps.repository.update(id, updates));
    return this.byId(id);
  }

  async updateProfile(id: UserId, changes: UpdateProfileInput): Promise<PublicUser> {
    // Keep the self-service allowlist enforced outside the HTTP adapter, too.
    const updates = Object.fromEntries(
      USER_PROFILE_FIELDS.filter(
        (field) => Object.hasOwn(changes, field) && changes[field] !== undefined,
      ).map((field) => [field, changes[field]]),
    );
    return this.update(id, updates);
  }

  async changePassword(id: UserId, version: number, input: ChangePasswordInput): Promise<void> {
    const { repository, passwords } = this.#deps;
    const snapshot = await repository.findPasswordById(id);
    if (
      snapshot?.auth_version !== version ||
      !(await passwords.compare(input.current_password, snapshot.password))
    ) {
      throw new DomainError('INVALID_CREDENTIALS', 'Invalid credentials');
    }

    const hash = await passwords.hash(input.password);
    if (!(await repository.replacePassword(id, version, hash))) {
      throw new DomainError('INVALID_CREDENTIALS', 'Invalid credentials');
    }
  }

  async remove(id: UserId, actorId?: UserId): Promise<void> {
    if (actorId === id) {
      throw new DomainError('SELF_ADMIN_CHANGE', 'Administrators cannot delete themselves');
    }

    assertFound(await this.#deps.repository.delete(id));
  }
}
