import { DomainError } from '../../../shared/models/domain-error.ts';
import type { PasswordHasher } from '../../auth/services/auth.ports.ts';
import { USER_ROLE } from '../constants/user-role.ts';
import { toPublicUser } from '../dtos/user.dto.ts';
import type { CreateUserInput, PublicUser, UpdateUserInput } from '../models/user.types.ts';
import type { AuthMetrics, UserRepository, UserUseCases } from './user.ports.ts';
import type { RegistrationResult, UserChanges, UserId, UserPage } from './user.types.ts';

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
  }: CreateUserInput): Promise<RegistrationResult> {
    const { repository, passwords, authMetrics } = this.#deps;
    // Fields are listed explicitly to prevent mass assignment.
    const id = await repository.create({
      username,
      first_name,
      last_name,
      email,
      age,
      password: await passwords.hash(password),
    });
    authMetrics?.registered();
    const user = await repository.findById(id);
    return user ? toPublicUser(user) : { message: 'User created' };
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

  async remove(id: UserId, actorId?: UserId): Promise<void> {
    if (actorId === id) {
      throw new DomainError('SELF_ADMIN_CHANGE', 'Administrators cannot delete themselves');
    }

    assertFound(await this.#deps.repository.delete(id));
  }
}
