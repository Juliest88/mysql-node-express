import { InfrastructureError } from '../../../shared/errors/infrastructure-error.ts';
import { DomainError } from '../../../shared/models/domain-error.ts';
import type { AuthUserReader, CredentialReader } from '../../auth/services/auth.ports.ts';
import type { AuthUserRecord, UserCredentialsRecord } from '../../auth/services/auth.types.ts';
import { isUserRole, USER_ROLE } from '../constants/user-role.ts';
import { registrationRole, USER_MUTABLE_FIELDS, USER_PUBLIC_FIELDS } from '../models/user.model.ts';
import type { CreateUserInput, PublicUser, UpdateUserInput } from '../models/user.types.ts';
import type { UserRepository } from '../services/user.ports.ts';
import type { PasswordSnapshot, UserId, UserPage } from '../services/user.types.ts';

type QueryResultHeader = { insertId: number; affectedRows: number };

type QueryFn = (sql: string, params?: unknown[]) => Promise<unknown>;

type UpdateEntry = [string, unknown];

type UserDatabase = {
  query: QueryFn;
  withTransaction: <T>(work: (transaction: { query: QueryFn }) => Promise<T>) => Promise<T>;
};

const LOCK_ADMINISTRATORS =
  'SELECT id = ? AS is_target FROM user WHERE role = ? ORDER BY id LIMIT 2 FOR UPDATE';
const UNIQUE_CONFLICTS = [
  ['uq_user_email', 'Email is already registered'],
  ['uq_user_username', 'Username is already taken'],
] as const;

const PUBLIC_COLUMNS = USER_PUBLIC_FIELDS.join(', ');
const PUBLIC_SELECT = `SELECT ${PUBLIC_COLUMNS} FROM user`;

// All lookup statements are fixed SQL; only values are supplied at runtime.
const LIST_USERS = `${PUBLIC_SELECT} WHERE id > ? ORDER BY id ASC LIMIT ?`;
const FIND_BY_ID = `${PUBLIC_SELECT} WHERE id = ? LIMIT 1`;
const FIND_BY_USERNAME = `${PUBLIC_SELECT} WHERE username = ? LIMIT 1`;
const FIND_AUTH_USER = `SELECT ${PUBLIC_COLUMNS}, auth_version FROM user WHERE id = ? LIMIT 1`;
const FIND_CREDENTIALS = `SELECT ${PUBLIC_COLUMNS}, password, auth_version FROM user WHERE email = ? LIMIT 1`;

const MUTABLE_COLUMNS: ReadonlySet<string> = new Set(USER_MUTABLE_FIELDS);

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

async function protectedMutation(
  database: UserDatabase,
  id: UserId,
  mutate: (query: QueryFn) => Promise<boolean>,
): Promise<boolean> {
  return database.withTransaction(async ({ query }) => {
    // A locking read observes committed changes even with REPEATABLE READ. Taking
    // admin locks in ID order via the role index, before touching the target, serializes removals.
    const administrators = (await query(LOCK_ADMINISTRATORS, [id, USER_ROLE.ADMIN])) as {
      is_target: number;
    }[];
    if (administrators.length === 1 && administrators[0]?.is_target === 1) {
      throw new DomainError('LAST_ADMIN', 'Cannot remove the last administrator');
    }
    return mutate(query);
  });
}

async function translateUserConflict<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!(error instanceof InfrastructureError) || error.code !== 'DATABASE_CONFLICT') throw error;
    const detail = error.cause instanceof Error ? error.cause.message : '';
    const conflict = UNIQUE_CONFLICTS.find(
      ([index]) =>
        // Only match the MySQL key name at the end, never an index-like string in user data.
        detail.endsWith(`'${index}'`) || detail.endsWith(`.${index}'`),
    );
    throw new DomainError('USER_CONFLICT', conflict?.[1] ?? 'Resource already exists', {
      cause: error,
    });
  }
}

/**
 * Creates a MySQL user repository backed by parameterized queries.
 */
export function createUserRepository(
  database: UserDatabase,
): UserRepository & AuthUserReader & CredentialReader {
  const { query } = database;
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

    findPasswordById(id: UserId): Promise<PasswordSnapshot | null> {
      return findBy('SELECT password, auth_version FROM user WHERE id = ? LIMIT 1', id);
    },

    async replacePassword(id: UserId, version: number, hash: string): Promise<boolean> {
      const result = (await query(
        'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
        [hash, id, version],
      )) as QueryResultHeader;
      return result.affectedRows === 1;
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
      const result = (await translateUserConflict(() =>
        query(
          `INSERT INTO user (username, password, first_name, last_name, email, age, role)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [username, password, first_name, last_name, email, age, registrationRole()],
        ),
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

      const mutate = async (execute: QueryFn) => {
        const result = (await execute(`UPDATE user SET ${assignments.join(', ')} WHERE id = ?`, [
          ...values,
          id,
        ])) as QueryResultHeader;
        return result.affectedRows > 0;
      };

      return translateUserConflict(() =>
        updates.role !== undefined && updates.role !== USER_ROLE.ADMIN
          ? protectedMutation(database, id, mutate)
          : mutate(query),
      );
    },

    delete(id: UserId): Promise<boolean> {
      return protectedMutation(database, id, async (execute) => {
        const result = (await execute('DELETE FROM user WHERE id = ?', [id])) as QueryResultHeader;
        return result.affectedRows > 0;
      });
    },
  };
}
