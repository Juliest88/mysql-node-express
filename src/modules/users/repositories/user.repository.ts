import {
  sql,
  sqlIdentifier,
  sqlList,
  type SqlStatement,
  type SqlValue,
} from '../../../shared/db/sql.ts';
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

type QueryFn = (statement: SqlStatement) => Promise<unknown>;

type UpdateEntry = [string, SqlValue];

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

const UNIQUE_CONFLICTS = [
  ['uq_user_email', 'Email is already registered'],
  ['uq_user_username', 'Username is already taken'],
] as const;

const PUBLIC_COLUMNS = sqlList(USER_PUBLIC_FIELDS.map(sqlIdentifier));
const PUBLIC_SELECT = sql`SELECT ${PUBLIC_COLUMNS} FROM user`;

// All lookup statements are fixed SQL; only values are supplied at runtime.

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
      await query(
        sql`SELECT id = ${id} AS is_target FROM user WHERE role = ${USER_ROLE.ADMIN} ORDER BY id LIMIT 2 FOR UPDATE`,
      ),
      (row): row is { is_target: number } =>
        isRecord(row) && (row.is_target === 0 || row.is_target === 1),
    );
    if (actorId !== undefined) {
      const [actor] = readRows(
        await query(sql`SELECT role FROM user WHERE id = ${actorId} FOR UPDATE`),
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

async function recordAudit(
  query: QueryFn,
  actorId: UserId,
  targetId: UserId,
  event: 'admin.user.updated' | 'admin.user.deleted' | 'user.password.changed',
  fields: readonly string[],
  requestId?: string,
): Promise<void> {
  await query(sql`INSERT INTO audit_events (actor_id, target_id, event_type, changed_fields, request_id)
    VALUES (${actorId}, ${targetId}, ${event}, ${JSON.stringify(fields)}, ${requestId ?? null})`);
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
    statement: SqlStatement,
    guard: (row: unknown) => row is T,
  ): Promise<T | null> {
    const rows = readRows(await query(statement), guard);

    return rows[0] ?? null;
  }

  return {
    async list({ limit, after }: UserPage): Promise<PublicUser[]> {
      return readRows(
        await query(sql`${PUBLIC_SELECT} WHERE id > ${after} ORDER BY id ASC LIMIT ${limit}`),
        publicRow,
      );
    },

    findById(id: UserId): Promise<PublicUser | null> {
      return findBy(sql`${PUBLIC_SELECT} WHERE id = ${id} LIMIT 1`, publicRow);
    },

    findAuthUser(id: UserId): Promise<AuthUserRecord | null> {
      return findBy(
        sql`SELECT ${PUBLIC_COLUMNS}, auth_version FROM user WHERE id = ${id} LIMIT 1`,
        authRow,
      );
    },

    findPasswordById(id: UserId): Promise<PasswordSnapshot | null> {
      return findBy(
        sql`SELECT password, auth_version FROM user WHERE id = ${id} LIMIT 1`,
        passwordRow,
      );
    },

    async replacePassword(
      id: UserId,
      version: number,
      hash: string,
      requestId?: string,
    ): Promise<boolean> {
      return database.withTransaction(async ({ query: execute }) => {
        const result = await execute(
          sql`UPDATE user SET password = ${hash}, auth_version = auth_version + 1 WHERE id = ${id} AND auth_version = ${version}`,
        );
        if (readCount(result, 'affectedRows') !== 1) return false;
        await recordAudit(execute, id, id, 'user.password.changed', ['password'], requestId);
        return true;
      });
    },

    findByUsername(username: string): Promise<PublicUser | null> {
      return findBy(sql`${PUBLIC_SELECT} WHERE username = ${username} LIMIT 1`, publicRow);
    },

    findCredentials(email: string): Promise<UserCredentialsRecord | null> {
      return findBy(
        sql`SELECT ${PUBLIC_COLUMNS}, password, auth_version FROM user WHERE email = ${email} LIMIT 1`,
        credentialsRow,
      );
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
          sql`INSERT INTO user (username, password, first_name, last_name, email, age, role)
           VALUES (${username}, ${password}, ${first_name}, ${last_name}, ${email}, ${age}, ${registrationRole()})`,
        ),
      );

      return readCount(result, 'insertId');
    },

    async update(
      id: UserId,
      updates: UpdateUserInput,
      actorId?: UserId,
      requestId?: string,
    ): Promise<boolean> {
      const entries: UpdateEntry[] = Object.entries(updates ?? {}).filter(
        ([, value]) => value !== undefined,
      );

      validateUpdates(updates, entries);

      const assignments = entries.map(([key, value]) => sql`${sqlIdentifier(key)} = ${value}`);
      if (invalidatesExistingTokens(entries)) {
        assignments.push(sql`auth_version = auth_version + 1`);
      }

      const mutate = async (execute: QueryFn) => {
        const result = await execute(sql`UPDATE user SET ${sqlList(assignments)} WHERE id = ${id}`);
        const changed = readCount(result, 'affectedRows') > 0;
        if (changed && actorId !== undefined) {
          await recordAudit(
            execute,
            actorId,
            id,
            'admin.user.updated',
            entries.map(([key]) => key),
            requestId,
          );
        }
        return changed;
      };

      const protectsAdmin = updates.role !== undefined && updates.role !== USER_ROLE.ADMIN;
      return translateUserConflict(() =>
        actorId !== undefined || protectsAdmin
          ? protectedMutation(database, id, mutate, actorId, protectsAdmin)
          : mutate(query),
      );
    },

    delete(id: UserId, actorId?: UserId, requestId?: string): Promise<boolean> {
      return protectedMutation(
        database,
        id,
        async (execute) => {
          const result = await execute(sql`DELETE FROM user WHERE id = ${id}`);
          const changed = readCount(result, 'affectedRows') > 0;
          if (changed && actorId !== undefined)
            await recordAudit(execute, actorId, id, 'admin.user.deleted', [], requestId);
          return changed;
        },
        actorId,
      );
    },
  };
}
