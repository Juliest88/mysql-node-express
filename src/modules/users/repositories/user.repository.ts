import {
  sql,
  sqlIdentifier,
  sqlList,
  type SqlStatement,
  type SqlValue,
} from '../../../shared/db/sql.ts';
import { InfrastructureError } from '../../../shared/errors/infrastructure-error.ts';
import { DomainError } from '../../../shared/models/domain-error.ts';
import { readCount, readRows } from '../../../shared/utils/database-results.ts';
import type { AuthUserReader, CredentialReader } from '../../auth/services/auth.ports.ts';
import type { AuthUserRecord, UserCredentialsRecord } from '../../auth/services/auth.types.ts';
import { isUserRole, USER_ROLE } from '../constants/user-role.constants.ts';
import { registrationRole, USER_MUTABLE_FIELDS, USER_PUBLIC_FIELDS } from '../models/user.model.ts';
import type { CreateUserInput, PublicUser, UpdateUserInput } from '../models/user.types.ts';
import type { UserRepository } from '../services/user.ports.ts';
import type { PasswordSnapshot, UserId, UserPage } from '../services/user.types.ts';
import { withAdminGuard } from './admin-guard.repository.ts';
import type { QueryFn, UserDatabase } from './user.repository.types.ts';
import { authRow, credentialsRow, passwordRow, publicRow } from './user.rows.ts';
import { mutateWithAdminAudit, recordAudit } from './user-audit.repository.ts';

type UpdateEntry = [string, SqlValue];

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

      const mutate = (execute: QueryFn) =>
        mutateWithAdminAudit(
          execute,
          sql`UPDATE user SET ${sqlList(assignments)} WHERE id = ${id}`,
          {
            actorId,
            targetId: id,
            event: 'admin.user.updated',
            fields: () => entries.map(([key]) => key),
            requestId,
          },
        );

      const protectsAdmin = updates.role !== undefined && updates.role !== USER_ROLE.ADMIN;
      return translateUserConflict(() =>
        actorId !== undefined || protectsAdmin
          ? withAdminGuard(
              database,
              { targetId: id, actorId, protectLastAdmin: protectsAdmin },
              mutate,
            )
          : mutate(query),
      );
    },

    delete(id: UserId, actorId?: UserId, requestId?: string): Promise<boolean> {
      return withAdminGuard(
        database,
        { targetId: id, actorId, protectLastAdmin: true },
        (execute) =>
          mutateWithAdminAudit(execute, sql`DELETE FROM user WHERE id = ${id}`, {
            actorId,
            targetId: id,
            event: 'admin.user.deleted',
            fields: () => [],
            requestId,
          }),
      );
    },
  };
}
