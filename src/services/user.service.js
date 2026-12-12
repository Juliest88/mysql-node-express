import { toPublicUser, toUserSession } from '../dtos/user.dto.js';
import HttpException from '../utils/HttpException.utils.js';

/** @typedef {import('../repositories/user.repository.js').PublicUser} PublicUser */
/** @typedef {import('../repositories/user.repository.js').UserCredentialsRecord} UserCredentialsRecord */
/** @typedef {import('../repositories/user.repository.js').CreateUserInput} CreateUserInput */
/** @typedef {import('../repositories/user.repository.js').UpdateUserInput} UpdateUserInput */

/**
 * @typedef {object} UserRepository
 * @property {(options: { limit: number, after: number }) => Promise<PublicUser[]>} list
 * @property {(id: number | string) => Promise<PublicUser | null>} findById
 * @property {(username: string) => Promise<PublicUser | null>} findByUsername
 * @property {(email: string) => Promise<UserCredentialsRecord | null>} findCredentials
 * @property {(user: CreateUserInput) => Promise<number>} create
 * @property {(id: number | string, updates: UpdateUserInput) => Promise<boolean>} update
 * @property {(id: number | string) => Promise<boolean>} delete
 */

/**
 * @typedef {object} PasswordHasher
 * @property {(password: string) => Promise<string>} hash
 * @property {(password: string, hash: string | undefined) => Promise<boolean>} compare
 */

/**
 * @typedef {object} TokenSigner
 * @property {(userId: number, authVersion?: number) => string | Promise<string>} sign
 */

/**
 * @typedef {object} AuthMetrics
 * @property {() => void} registered
 * @property {() => void} loginSucceeded
 * @property {() => void} loginRejected
 */

/**
 * @typedef {object} UserServiceDependencies
 * @property {UserRepository} repository
 * @property {PasswordHasher} passwords
 * @property {TokenSigner} tokens
 * @property {Pick<ReturnType<typeof import('./refresh-token.service.js').createRefreshTokenService>, 'issue'>} [refreshSessions]
 * @property {AuthMetrics} [authMetrics]
 */

/**
 * @template T
 * @param {T | null | false} result
 * @returns {T}
 */
function assertFound(result) {
  if (!result) {
    throw new HttpException(404, 'User not found');
  }
  return result;
}

/**
 * @param {Record<string, unknown>} object
 * @returns {Record<string, unknown>}
 */
function omitUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/**
 * Creates the user domain service orchestrating persistence, password hashing, and session tokens.
 *
 * @param {UserServiceDependencies} dependencies
 */
export function createUserService({ repository, passwords, tokens, refreshSessions, authMetrics }) {
  /**
   * Re-reads a user that was just written.
   *
   * @param {number | string} id
   */
  const reloadPublicUser = async (id) => toPublicUser(assertFound(await repository.findById(id)));

  /**
   * confirm_password is validated upstream and must never be persisted.
   *
   * @param {UpdateUserInput & { confirm_password?: unknown }} changes
   * @returns {Promise<UpdateUserInput>}
   */
  const buildUpdates = async ({ confirm_password: _ignored, password, ...fields }) => {
    /** @type {UpdateUserInput} */
    const updates = omitUndefined(fields);

    if (password !== undefined) {
      updates.password = await passwords.hash(password);
    }

    return updates;
  };

  return {
    /**
     * @param {{ limit: number, after: number }} options
     */
    async list(options) {
      const users = await repository.list(options);
      return users.map((user) => toPublicUser(user));
    },

    /**
     * @param {number | string} id
     */
    async byId(id) {
      return toPublicUser(assertFound(await repository.findById(id)));
    },

    /**
     * @param {string} username
     */
    async byUsername(username) {
      return toPublicUser(assertFound(await repository.findByUsername(username)));
    },

    /**
     * @param {CreateUserInput} input
     */
    async register({ username, first_name, last_name, email, age, password }) {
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

    /**
     * @param {number | string} id
     * @param {UpdateUserInput & { confirm_password?: unknown }} changes
     */
    async update(id, changes) {
      const updates = await buildUpdates(changes);

      if (Object.keys(updates).length === 0) {
        throw new HttpException(400, 'No update fields provided');
      }

      assertFound(await repository.update(id, updates));
      return reloadPublicUser(id);
    },

    /**
     * @param {number | string} id
     */
    async remove(id) {
      assertFound(await repository.delete(id));
    },

    /**
     * @param {{ email: string, password: string }} credentials
     */
    async login({ email, password }) {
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
