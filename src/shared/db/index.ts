import type { ExecuteValues, Pool, PoolConnection, PoolOptions, QueryResult } from 'mysql2/promise';
import mysql from 'mysql2/promise';

import { DEFAULT_DB_OPERATION_TIMEOUT_MS } from '../../config/index.ts';
import {
  InfrastructureError,
  type InfrastructureErrorCode,
} from '../errors/infrastructure-error.ts';
import { assertStatement, sql, type SqlStatement } from './sql.ts';

type QueryFn = (statement: SqlStatement) => Promise<QueryResult>;

type CreateDatabaseOptions = {
  createPool?: (options: PoolOptions) => Pool;
  timeoutMs?: number;
};

export const DB_SCHEMA_NOT_READY = 'DB_SCHEMA_NOT_READY';
const DB_ACQUIRE_TIMEOUT = 'DB_ACQUIRE_TIMEOUT';
const DB_COMMAND_TIMEOUT = 'DB_COMMAND_TIMEOUT';
const SCHEMA_PROBE = sql`SELECT user.id, user.username, user.password, user.first_name, user.last_name,
    user.email, user.role, user.age, user.created_at, user.updated_at, user.auth_version,
    refresh_tokens.token_hash, refresh_tokens.family_id, refresh_tokens.user_id,
    refresh_tokens.auth_version, refresh_tokens.expires_at, refresh_tokens.used,
    audit_events.id, audit_events.actor_id, audit_events.target_id, audit_events.event_type,
    audit_events.changed_fields, audit_events.request_id, audit_events.created_at
   FROM user CROSS JOIN refresh_tokens CROSS JOIN audit_events LIMIT 0`;

const ROLE_SCHEMA_PROBE = sql`
  SELECT 1 AS ready
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user' AND COLUMN_NAME = 'role'
    AND BINARY COLUMN_TYPE = 'enum(''Admin'',''Member'')'
    AND BINARY COLUMN_DEFAULT = 'Member'
    AND IS_NULLABLE = 'NO'
`;

const SCHEMA_ERROR_CODES: ReadonlySet<unknown> = new Set([
  'ER_BAD_FIELD_ERROR',
  'ER_NO_SUCH_TABLE',
]);

const MYSQL_ERROR_MAPPERS: Readonly<Partial<Record<string, [InfrastructureErrorCode, string]>>> = {
  ECONNREFUSED: ['DB_UNAVAILABLE', 'Database unavailable'],
  ECONNRESET: ['DB_UNAVAILABLE', 'Database unavailable'],
  ETIMEDOUT: ['DB_UNAVAILABLE', 'Database unavailable'],
  PROTOCOL_CONNECTION_LOST: ['DB_UNAVAILABLE', 'Database unavailable'],
  ER_CON_COUNT_ERROR: ['DB_UNAVAILABLE', 'Database unavailable'],
  ER_LOCK_DEADLOCK: ['DB_DEADLOCK', 'Database deadlock'],
  ER_DUP_ENTRY: ['DATABASE_CONFLICT', 'Resource already exists'],
  ER_TRUNCATED_WRONG_VALUE_FOR_FIELD: ['DATABASE_INVALID_VALUE', 'Invalid field value'],
  ER_NO_REFERENCED_ROW_2: ['DATABASE_MISSING_REFERENCE', 'Referenced resource does not exist'],
};

const getErrorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/**
 * Translates known MySQL driver error codes into application failures.
 */
function mapDatabaseError(error: unknown): unknown {
  const code = getErrorCode(error);
  const mapper = typeof code === 'string' ? MYSQL_ERROR_MAPPERS[code] : undefined;
  return mapper ? new InfrastructureError(...mapper, { cause: error }) : error;
}

function unavailable(
  code: InfrastructureErrorCode,
  message = 'Service unavailable',
  cause?: unknown,
) {
  return new InfrastructureError(code, message, { cause });
}

function mapSchemaError(error: unknown) {
  const code = getErrorCode(error);
  if (!SCHEMA_ERROR_CODES.has(code)) return error;

  return unavailable(DB_SCHEMA_NOT_READY, 'Database schema is not ready; run make migrate', error);
}

/**
 * Bounds the caller's wait. The owner of the resource is responsible for cleanup.
 */
async function withDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  code: InfrastructureErrorCode,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(unavailable(code)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A pool request cannot be cancelled. If its connection arrives late,
 * return it unused; errors on late cleanup must not become unhandled rejections.
 */
async function acquireConnection(pool: Pool, timeoutMs: number) {
  const pending = pool.getConnection();
  try {
    return await withDeadline(pending, timeoutMs, DB_ACQUIRE_TIMEOUT);
  } catch (error) {
    if (getErrorCode(error) === DB_ACQUIRE_TIMEOUT) {
      void pending.then((connection) => connection.release()).catch(() => {});
    }
    throw error;
  }
}

/**
 * A timed-out command may still be in flight. Never return its connection to the pool.
 */
function createLease(connection: PoolConnection, timeoutMs: number) {
  let discarded = false;

  function discard() {
    if (discarded) return;
    discarded = true;
    connection.destroy();
  }

  async function run<T>(operation: () => Promise<T>) {
    if (discarded) throw unavailable(DB_COMMAND_TIMEOUT);
    try {
      return await withDeadline(operation(), timeoutMs, DB_COMMAND_TIMEOUT);
    } catch (error) {
      if (getErrorCode(error) === DB_COMMAND_TIMEOUT) discard();
      throw error;
    }
  }

  return {
    run,
    discard,
    release() {
      if (!discarded) connection.release();
    },

    async query(statement: SqlStatement) {
      assertStatement(statement);
      const [rows] = await run(
        () =>
          // Registered immutable statement; values are bound by mysql2.
          connection.execute(statement.text, [...statement.values] as ExecuteValues), // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
      );
      return rows;
    },
  };
}

async function runTransaction<T>(
  connection: PoolConnection,
  lease: ReturnType<typeof createLease>,
  callback: (tx: { query: QueryFn }) => Promise<T>,
): Promise<T> {
  try {
    await lease.run(() => connection.beginTransaction());
    const result = await callback({ query: lease.query });
    // A commit timeout leaves the outcome unknown. Do not retry the transaction here.
    await lease.run(() => connection.commit());
    return result;
  } catch (error) {
    // If rollback fails, never reuse a connection with unknown state.
    await lease.run(() => connection.rollback()).catch(() => lease.discard());
    throw mapDatabaseError(error);
  }
}

export function createDatabase(
  config: PoolOptions,
  {
    createPool = mysql.createPool,
    timeoutMs = DEFAULT_DB_OPERATION_TIMEOUT_MS,
  }: CreateDatabaseOptions = {},
) {
  const pool = createPool({ ...config, multipleStatements: false });

  async function withConnection<T>(
    work: (connection: PoolConnection, lease: ReturnType<typeof createLease>) => Promise<T>,
  ) {
    const connection = await acquireConnection(pool, timeoutMs).catch((error: unknown) => {
      throw mapDatabaseError(error);
    });
    const lease = createLease(connection, timeoutMs);
    try {
      return await work(connection, lease);
    } finally {
      lease.release();
    }
  }

  return {
    async ready() {
      try {
        await withConnection(async (_connection, lease) => {
          await lease.query(SCHEMA_PROBE);
          const rows = await lease.query(ROLE_SCHEMA_PROBE);
          if (Array.isArray(rows) && rows.length === 0) {
            throw unavailable(
              DB_SCHEMA_NOT_READY,
              'Database schema is not ready; run make migrate',
            );
          }
        });
      } catch (error) {
        throw mapSchemaError(error);
      }
    },

    async query(statement: SqlStatement) {
      assertStatement(statement);
      try {
        // Forward only the runtime-verified statement to the prepared executor.
        return await withConnection((_connection, lease) => lease.query(statement)); // nosemgrep: javascript.lang.security.audit.sqli.node-mysql-sqli.node-mysql-sqli
      } catch (error) {
        throw mapDatabaseError(error);
      }
    },

    withTransaction<T>(callback: (tx: { query: QueryFn }) => Promise<T>): Promise<T> {
      return withConnection(async (connection, lease) => {
        try {
          return await withDeadline(
            runTransaction(connection, lease, callback),
            timeoutMs,
            DB_COMMAND_TIMEOUT,
          );
        } catch (error) {
          if (getErrorCode(error) === DB_COMMAND_TIMEOUT) lease.discard();
          throw error;
        }
      });
    },

    close() {
      return pool.end();
    },
  };
}
