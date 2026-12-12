import { isUserRole } from '../constants/user-role.ts';
import { registrationRole, USER_PUBLIC_FIELDS } from '../models/user.model.ts';
import type {
  AuthUserRecord,
  CreateUserInput,
  PublicUser,
  UpdateUserInput,
  UserCredentialsRecord,
} from '../models/user.types.ts';
import type { AuthUserReader } from '../services/auth.ports.ts';
import type { UserRepository } from '../services/user.ports.ts';
import type { UserId, UserPage } from '../services/user.types.ts';

type QueryResultHeader = { insertId: number; affectedRows: number };

type QueryFn = (sql: string, params?: unknown[]) => Promise<unknown>;

type UpdateEntry = [string, unknown];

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
 */
function validateUpdates(
  updates: UpdateUserInput | null | undefined,
  entries: UpdateEntry[],
): void {
  if (entries.length === 0 || entries.some(([key]) => !MUTABLE_COLUMNS.has(key))) {
    throw new TypeError('Invalid or empty update fields');
  }

  const roleProvided = Boolean(updates) && Object.hasOwn(updates as UpdateUserInput, 'role');
  if (roleProvided && !isUserRole((updates as UpdateUserInput).role)) {
    throw new TypeError('Invalid user role');
  }
}

/**
 * Determines whether updating the given entries requires invalidating existing user tokens.
 */
function invalidatesExistingTokens(entries: UpdateEntry[]): boolean {
  return entries.some(([key]) => key === 'password' || key === 'email');
}

/**
 * Creates a MySQL user repository backed by parameterized queries.
 */
export function createUserRepository(query: QueryFn): UserRepository & AuthUserReader {
  async function findBy<T>(sql: string, value: unknown): Promise<T | null> {
    const rows = (await query(sql, [value])) as T[];

    return rows[0] ?? null;
  }

  return {
    async list({ limit, after }: UserPage): Promise<PublicUser[]> {
      return (await query(LIST_USERS, [after, limit])) as PublicUser[];
    },

    findById(id: UserId): Promise<PublicUser | null> {
      return findBy(FIND_BY_ID, id);
    },

    findAuthUser(id: UserId): Promise<AuthUserRecord | null> {
      return findBy(FIND_AUTH_USER, id);
    },

    findByUsername(username: string): Promise<PublicUser | null> {
      return findBy(FIND_BY_USERNAME, username);
    },

    findCredentials(email: string): Promise<UserCredentialsRecord | null> {
      return findBy(FIND_CREDENTIALS, email);
    },

    async create({
      username,
      password,
      first_name,
      last_name,
      email,
      age = 0,
    }: CreateUserInput): Promise<number> {
      const result = (await query(
        `INSERT INTO user (username, password, first_name, last_name, email, age, role)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [username, password, first_name, last_name, email, age, registrationRole()],
      )) as QueryResultHeader;

      return result.insertId;
    },

    async update(id: UserId, updates: UpdateUserInput): Promise<boolean> {
      const entries: UpdateEntry[] = Object.entries(updates ?? {}).filter(
        ([, value]) => value !== undefined,
      );

      validateUpdates(updates, entries);

      const assignments = entries.map(([key]) => `${key} = ?`);
      if (invalidatesExistingTokens(entries)) {
        assignments.push('auth_version = auth_version + 1');
      }
      const values = entries.map(([, value]) => value);

      const result = (await query(`UPDATE user SET ${assignments.join(', ')} WHERE id = ?`, [
        ...values,
        id,
      ])) as QueryResultHeader;

      return result.affectedRows > 0;
    },

    async delete(id: UserId): Promise<boolean> {
      const result = (await query('DELETE FROM user WHERE id = ?', [id])) as QueryResultHeader;
      return result.affectedRows > 0;
    },
  };
}
