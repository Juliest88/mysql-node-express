import { toPublicUser, toUserSession } from '../dtos/user.dto.ts';
import type {
  CreateUserInput,
  LoginInput,
  PublicUser,
  UpdateUserInput,
} from '../models/user.types.ts';
import HttpException from '../utils/HttpException.utils.ts';
import type { PasswordHasher, TokenSigner } from './auth.ports.ts';
import type { RefreshSessions } from './refresh-token.ports.ts';
import type { AuthMetrics, UserRepository, UserUseCases } from './user.ports.ts';
import type {
  LoginResult,
  RegistrationResult,
  UserChanges,
  UserId,
  UserPage,
} from './user.types.ts';

interface UserServiceDependencies {
  repository: UserRepository;
  passwords: PasswordHasher;
  tokens: TokenSigner;
  refreshSessions?: Pick<RefreshSessions, 'issue'>;
  authMetrics?: AuthMetrics;
}

function assertFound<T>(result: T | null | false): T {
  if (!result) {
    throw new HttpException(404, 'User not found');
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

  async update(id: UserId, changes: UserChanges): Promise<PublicUser> {
    const updates = await this.#buildUpdates(changes);

    if (Object.keys(updates).length === 0) {
      throw new HttpException(400, 'No update fields provided');
    }

    assertFound(await this.#deps.repository.update(id, updates));
    return this.byId(id);
  }

  async remove(id: UserId): Promise<void> {
    assertFound(await this.#deps.repository.delete(id));
  }

  async login({ email, password }: LoginInput): Promise<LoginResult> {
    const { repository, passwords, tokens, refreshSessions, authMetrics } = this.#deps;
    const user = await repository.findCredentials(email);
    // Compare even when there is no user, so response timing can stay uniform.
    const isPasswordValid = await passwords.compare(password, user?.password);

    if (!user || !isPasswordValid) {
      authMetrics?.loginRejected();
      throw new HttpException(401, 'Invalid credentials');
    }

    const token = await tokens.sign(user.id, user.auth_version);
    const refreshToken = await refreshSessions?.issue(user.id, user.auth_version);
    authMetrics?.loginSucceeded();
    const session = toUserSession(user, token);
    return refreshToken === undefined ? session : { ...session, refresh_token: refreshToken };
  }
}
