import {
  InfrastructureError,
  type InfrastructureErrorCode,
} from '../errors/infrastructure-error.ts';

export const DB_SCHEMA_NOT_READY = 'DB_SCHEMA_NOT_READY';
export const DB_ACQUIRE_TIMEOUT = 'DB_ACQUIRE_TIMEOUT';
export const DB_COMMAND_TIMEOUT = 'DB_COMMAND_TIMEOUT';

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

export const getErrorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/**
 * Translates known MySQL driver error codes into application failures.
 */
export function mapDatabaseError(error: unknown): unknown {
  const code = getErrorCode(error);
  const mapper =
    typeof code === 'string' && Object.hasOwn(MYSQL_ERROR_MAPPERS, code)
      ? MYSQL_ERROR_MAPPERS[code]
      : undefined;
  return mapper ? new InfrastructureError(...mapper, { cause: error }) : error;
}

export function unavailable(
  code: InfrastructureErrorCode,
  message = 'Service unavailable',
  cause?: unknown,
) {
  return new InfrastructureError(code, message, { cause });
}

export function mapSchemaError(error: unknown) {
  const code = getErrorCode(error);
  if (!SCHEMA_ERROR_CODES.has(code)) return error;

  return unavailable(DB_SCHEMA_NOT_READY, 'Database schema is not ready; run make migrate', error);
}
