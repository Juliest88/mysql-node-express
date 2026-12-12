import { toPublicUser, toUserSession } from '../dtos/user.dto.ts';
import type {
  CreateUserInput,
  LoginInput,
  PublicUser,
  UpdateUserInput,
  UserCredentialsRecord,
} from '../models/user.model.ts';
import HttpException from '../utils/HttpException.utils.ts';

export interface UserRepository {
  list: (options: { limit: number; after: number }) => Promise<PublicUser[]>;
  findById: (id: number | string) => Promise<PublicUser | null>;
  findByUsername: (username: string) => Promise<PublicUser | null>;
  findCredentials: (email: string) => Promise<UserCredentialsRecord | null>;
  create: (user: CreateUserInput) => Promise<number>;
  update: (id: number | string, updates: UpdateUserInput) => Promise<boolean>;
  delete: (id: number | string) => Promise<boolean>;
}

export interface PasswordHasher {
  hash: (password: string) => Promise<string>;
  compare: (password: string, hash: string | undefined) => Promise<boolean>;
}

export interface TokenSigner {
  sign: (userId: number, authVersion?: number) => string | Promise<string>;
}

export interface AuthMetrics {
  registered: () => void;
  loginSucceeded: () => void;
  loginRejected: () => void;
}

export interface UserServiceDependencies {
  repository: UserRepository;
  passwords: PasswordHasher;
  tokens: TokenSigner;
  refreshSessions?: { issue: (userId: number, authVersion: number) => Promise<string> };
  authMetrics?: AuthMetrics;
}

function assertFound<T>(result: T | null | false): T {
  if (!result) {
    throw new HttpException(404, 'User not found');
  }
  return result;
}

function omitUndefined(object: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/**
 * Creates the user domain service orchestrating persistence, password hashing, and session tokens.
 *
 */
export function createUserService({
  repository,
  passwords,
  tokens,
  refreshSessions,
  authMetrics,
}: UserServiceDependencies) {
  /**
   * Re-reads a user that was just written.
   *
   */
  const reloadPublicUser = async (id: number | string) =>
    toPublicUser(assertFound(await repository.findById(id)));

  /**
   * confirm_password is validated upstream and must never be persisted.
   *
   */
  const buildUpdates = async ({
    confirm_password: _ignored,
    password,
    ...fields
  }: UpdateUserInput & { confirm_password?: unknown }): Promise<UpdateUserInput> => {
    const updates: UpdateUserInput = omitUndefined(fields);

    if (password !== undefined) {
      updates.password = await passwords.hash(password);
    }

    return updates;
  };

  return {
    async list(options: { limit: number; after: number }) {
      const users = await repository.list(options);
      return users.map((user) => toPublicUser(user));
    },

    async byId(id: number | string) {
      return toPublicUser(assertFound(await repository.findById(id)));
    },

    async byUsername(username: string) {
      return toPublicUser(assertFound(await repository.findByUsername(username)));
    },

    async register({ username, first_name, last_name, email, age, password }: CreateUserInput) {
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
    },

    async update(id: number | string, changes: UpdateUserInput & { confirm_password?: unknown }) {
      const updates = await buildUpdates(changes);

      if (Object.keys(updates).length === 0) {
        throw new HttpException(400, 'No update fields provided');
      }

      assertFound(await repository.update(id, updates));
      return reloadPublicUser(id);
    },

    async remove(id: number | string) {
      assertFound(await repository.delete(id));
    },

    async login({ email, password }: LoginInput) {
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
    },
  };
}
