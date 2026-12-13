import { InfrastructureError } from '../../../shared/errors/infrastructure-error.ts';
import { DomainError } from '../../../shared/models/domain-error.ts';
import {
  isInteger,
  isRecord,
  readCount,
  readRows,
} from '../../../shared/utils/database-results.ts';
import type { AuthUserReader, CredentialReader } from '../../auth/services/auth.ports.ts';
import type { AuthUserRecord, UserCredentialsRecord } from '../../auth/services/auth.types.ts';
import { isUserRole, USER_ROLE } from '../constants/user-role.ts';
import { registrationRole, USER_MUTABLE_FIELDS, USER_PUBLIC_FIELDS } from '../models/user.model.ts';
import type { CreateUserInput, PublicUser, UpdateUserInput } from '../models/user.types.ts';
import type { UserRepository } from '../services/user.ports.ts';
import type { PasswordSnapshot, UserId, UserPage } from '../services/user.types.ts';

type QueryFn = (sql: string, params?: unknown[]) => Promise<unknown>;

type UpdateEntry = [string, unknown];

type UserDatabase = {
  query: QueryFn;
  withTransaction: <T>(work: (transaction: { query: QueryFn }) => Promise<T>) => Promise<T>;
};

function publicRow(row: unknown): row is PublicUser {
  return (
    isRecord(row) &&
    isInteger(row.id) &&
    typeof row.username === 'string' &&
    typeof row.first_name === 'string' &&
    typeof row.last_name === 'string' &&
    typeof row.email === 'string' &&
    isUserRole(row.role) &&
    isInteger(row.age) &&
    (row.created_at === undefined ||
      row.created_at instanceof Date ||
      typeof row.created_at === 'string') &&
    (row.updated_at === undefined ||
      row.updated_at instanceof Date ||
      typeof row.updated_at === 'string')
  );
}

function passwordRow(row: unknown): row is PasswordSnapshot {
  return isRecord(row) && typeof row.password === 'string' && isInteger(row.auth_version);
}

function authRow(row: unknown): row is AuthUserRecord {
  return publicRow(row) && isRecord(row) && isInteger(row.auth_version);
}

function credentialsRow(row: unknown): row is UserCredentialsRecord {
  return authRow(row) && passwordRow(row);
}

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

  const roleProvided = updates !== null && updates !== undefined && Object.hasOwn(updates, 'role');
  if (roleProvided && !isUserRole(updates?.role)) {
    throw new TypeError('Invalid user role');
  }
}

/**
 * Determines whether updating the given entries requires invalidating existing user tokens.
 */
function invalidatesExistingTokens(entries: UpdateEntry[]): boolean {
  return entries.some(([key]) => key === 'password' || key === 'email' || key === 'role');
}

async function protectedMutation(
  database: UserDatabase,
  id: UserId,
  mutate: (query: QueryFn) => Promise<boolean>,
  actorId?: UserId,
  protectLastAdmin = true,
): Promise<boolean> {
  return database.withTransaction(async ({ query }) => {
    // A locking read observes committed changes even with REPEATABLE READ. Taking
    // admin locks in ID order via the role index, before touching the target, serializes removals.
    const administrators = readRows(
      await query(LOCK_ADMINISTRATORS, [id, USER_ROLE.ADMIN]),
      (row): row is { is_target: number } =>
        isRecord(row) && (row.is_target === 0 || row.is_target === 1),
    );
    if (actorId !== undefined) {
      const [actor] = readRows(
        await query('SELECT role FROM user WHERE id = ? FOR UPDATE', [actorId]),
        (row): row is { role: typeof USER_ROLE.ADMIN | typeof USER_ROLE.MEMBER } =>
          isRecord(row) && isUserRole(row.role),
      );
      if (actor?.role !== USER_ROLE.ADMIN) {
        throw new DomainError('ADMIN_REQUIRED', 'Forbidden');
      }
    }
    if (protectLastAdmin && administrators.length === 1 && administrators[0]?.is_target === 1) {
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
  async function findBy<T>(
    sql: string,
    value: unknown,
    guard: (row: unknown) => row is T,
  ): Promise<T | null> {
    const rows = readRows(await query(sql, [value]), guard);

    return rows[0] ?? null;
  }

  return {
    async list({ limit, after }: UserPage): Promise<PublicUser[]> {
      return readRows(await query(LIST_USERS, [after, limit]), publicRow);
    },

    findById(id: UserId): Promise<PublicUser | null> {
      return findBy(FIND_BY_ID, id, publicRow);
    },

    findAuthUser(id: UserId): Promise<AuthUserRecord | null> {
      return findBy(FIND_AUTH_USER, id, authRow);
    },

    findPasswordById(id: UserId): Promise<PasswordSnapshot | null> {
      return findBy(
        'SELECT password, auth_version FROM user WHERE id = ? LIMIT 1',
        id,
        passwordRow,
      );
    },

    async replacePassword(id: UserId, version: number, hash: string): Promise<boolean> {
      const result = await query(
        'UPDATE user SET password = ?, auth_version = auth_version + 1 WHERE id = ? AND auth_version = ?',
        [hash, id, version],
      );
      return readCount(result, 'affectedRows') === 1;
    },

    findByUsername(username: string): Promise<PublicUser | null> {
      return findBy(FIND_BY_USERNAME, username, publicRow);
    },

    findCredentials(email: string): Promise<UserCredentialsRecord | null> {
      return findBy(FIND_CREDENTIALS, email, credentialsRow);
    },

    async create({
      username,
      password,
      first_name,
      last_name,
      email,
      age = 0,
    }: CreateUserInput): Promise<number> {
      const result = await translateUserConflict(() =>
        query(
          `INSERT INTO user (username, password, first_name, last_name, email, age, role)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [username, password, first_name, last_name, email, age, registrationRole()],
        ),
      );

      return readCount(result, 'insertId');
    },

    async update(id: UserId, updates: UpdateUserInput, actorId?: UserId): Promise<boolean> {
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
        const result = await execute(`UPDATE user SET ${assignments.join(', ')} WHERE id = ?`, [
          ...values,
          id,
        ]);
        return readCount(result, 'affectedRows') > 0;
      };

      const protectsAdmin = updates.role !== undefined && updates.role !== USER_ROLE.ADMIN;
      return translateUserConflict(() =>
        actorId !== undefined || protectsAdmin
          ? protectedMutation(database, id, mutate, actorId, protectsAdmin)
          : mutate(query),
      );
    },

    delete(id: UserId, actorId?: UserId): Promise<boolean> {
      return protectedMutation(
        database,
        id,
        async (execute) => {
          const result = await execute('DELETE FROM user WHERE id = ?', [id]);
          return readCount(result, 'affectedRows') > 0;
        },
        actorId,
      );
    },
  };
}
