import { isUserRole, registrationRole, USER_PUBLIC_FIELDS } from '../models/user.model.js';

/** @typedef {import('../constants/user-role.js').UserRole} UserRole */

/**
 * @typedef {object} PublicUser
 * @property {number} id
 * @property {string} username
 * @property {string} first_name
 * @property {string} last_name
 * @property {string} email
 * @property {UserRole} role
 * @property {number} age
 * @property {Date | string} [created_at]
 * @property {Date | string} [updated_at]
 */

/**
 * @typedef {PublicUser & { auth_version: number }} AuthUserRecord
 */

/**
 * @typedef {AuthUserRecord & { password: string }} UserCredentialsRecord
 */

/**
 * @typedef {object} CreateUserInput
 * @property {string} username
 * @property {string} password
 * @property {string} first_name
 * @property {string} last_name
 * @property {string} email
 * @property {number} [age]
 */

/**
 * @typedef {object} UpdateUserInput
 * @property {string} [username]
 * @property {string} [first_name]
 * @property {string} [last_name]
 * @property {string} [email]
 * @property {UserRole} [role]
 * @property {number} [age]
 * @property {string} [password]
 */

/**
 * @typedef {{ insertId: number, affectedRows: number }} QueryResultHeader
 */

/**
 * @typedef {(sql: string, params?: unknown[]) => Promise<unknown>} QueryFn
 */

const PUBLIC_COLUMNS = USER_PUBLIC_FIELDS.join(', ');
const PUBLIC_SELECT = `SELECT ${PUBLIC_COLUMNS} FROM user`;

// All lookup statements are fixed SQL; only values are supplied at runtime.
const LIST_USERS = `${PUBLIC_SELECT} WHERE id > ? ORDER BY id ASC LIMIT ?`;
const FIND_BY_ID = `${PUBLIC_SELECT} WHERE id = ? LIMIT 1`;
const FIND_BY_USERNAME = `${PUBLIC_SELECT} WHERE username = ? LIMIT 1`;
const FIND_AUTH_USER = `SELECT ${PUBLIC_COLUMNS}, auth_version FROM user WHERE id = ? LIMIT 1`;
const FIND_CREDENTIALS = `SELECT ${PUBLIC_COLUMNS}, password, auth_version FROM user WHERE email = ? LIMIT 1`;

const MUTABLE_COLUMNS = new Set([
  'username',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
  'password',
]);

/**
 * Validates that update entries target allowed mutable columns and valid role values.
 *
 * @param {UpdateUserInput | null | undefined} updates
 * @param {[string, unknown][]} entries
 */
function validateUpdates(updates, entries) {
  if (entries.length === 0 || entries.some(([key]) => !MUTABLE_COLUMNS.has(key))) {
    throw new TypeError('Invalid or empty update fields');
  }

  const roleProvided =
    Boolean(updates) && Object.hasOwn(/** @type {UpdateUserInput} */ (updates), 'role');
  if (roleProvided && !isUserRole(/** @type {UpdateUserInput} */ (updates).role)) {
    throw new TypeError('Invalid user role');
  }
}

/**
 * Determines whether updating the given entries requires invalidating existing user tokens.
 *
 * @param {[string, unknown][]} entries
 * @returns {boolean}
 */
function invalidatesExistingTokens(entries) {
  return entries.some(([key]) => key === 'password' || key === 'email');
}

/**
 * Creates a MySQL user repository backed by parameterized queries.
 *
 * @param {QueryFn} query
 */
export function createUserRepository(query) {
  /**
   * @template T
   * @param {string} sql
   * @param {unknown} value
   * @returns {Promise<T | null>}
   */
  async function findBy(sql, value) {
    const rows = /** @type {T[]} */ (await query(sql, [value]));

    return rows[0] ?? null;
  }

  return {
    /**
     * @param {{ limit: number, after: number }} pagination
     * @returns {Promise<PublicUser[]>}
     */
    async list({ limit, after }) {
      return /** @type {PublicUser[]} */ (await query(LIST_USERS, [after, limit]));
    },

    /**
     * @param {number | string} id
     * @returns {Promise<PublicUser | null>}
     */
    findById(id) {
      return findBy(FIND_BY_ID, id);
    },

    /**
     * @param {number | string} id
     * @returns {Promise<AuthUserRecord | null>}
     */
    findAuthUser(id) {
      return findBy(FIND_AUTH_USER, id);
    },

    /**
     * @param {string} username
     * @returns {Promise<PublicUser | null>}
     */
    findByUsername(username) {
      return findBy(FIND_BY_USERNAME, username);
    },

    /**
     * @param {string} email
     * @returns {Promise<UserCredentialsRecord | null>}
     */
    findCredentials(email) {
      return findBy(FIND_CREDENTIALS, email);
    },

    /**
     * @param {CreateUserInput} user
     * @returns {Promise<number>}
     */
    async create({ username, password, first_name, last_name, email, age = 0 }) {
      const result = /** @type {QueryResultHeader} */ (
        await query(
          `INSERT INTO user (username, password, first_name, last_name, email, age, role)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [username, password, first_name, last_name, email, age, registrationRole()],
        )
      );

      return result.insertId;
    },

    /**
     * @param {number | string} id
     * @param {UpdateUserInput} updates
     * @returns {Promise<boolean>}
     */
    async update(id, updates) {
      const entries = Object.entries(updates ?? {}).filter(([, value]) => value !== undefined);

      validateUpdates(updates, entries);

      const assignments = entries.map(([key]) => `${key} = ?`);
      if (invalidatesExistingTokens(entries)) {
        assignments.push('auth_version = auth_version + 1');
      }
      const values = entries.map(([, value]) => value);

      const result = /** @type {QueryResultHeader} */ (
        await query(`UPDATE user SET ${assignments.join(', ')} WHERE id = ?`, [...values, id])
      );

      return result.affectedRows > 0;
    },

    /**
     * @param {number | string} id
     * @returns {Promise<boolean>}
     */
    async delete(id) {
      const result = /** @type {QueryResultHeader} */ (
        await query('DELETE FROM user WHERE id = ?', [id])
      );
      return result.affectedRows > 0;
    },
  };
}
