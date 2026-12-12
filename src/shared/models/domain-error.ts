export type DomainErrorCode =
  | 'USER_NOT_FOUND'
  | 'USER_CONFLICT'
  | 'INVALID_USER_UPDATE'
  | 'LAST_ADMIN'
  | 'SELF_ADMIN_CHANGE'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_REFRESH_TOKEN'
  | 'DATABASE_CONFLICT'
  | 'DATABASE_INVALID_VALUE'
  | 'DATABASE_MISSING_REFERENCE'
  | 'DB_SCHEMA_NOT_READY'
  | 'DB_DEADLOCK'
  | 'DB_ACQUIRE_TIMEOUT'
  | 'DB_COMMAND_TIMEOUT';

/** Application failures carry a stable code and a message safe for the intended boundary. */
export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DomainError';
    this.code = code;
  }
}
