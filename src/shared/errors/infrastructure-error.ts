export const REDIS_RATE_LIMIT_UNAVAILABLE = 'REDIS_RATE_LIMIT_UNAVAILABLE';

export type InfrastructureErrorCode =
  | 'DATABASE_CONFLICT'
  | 'DATABASE_INVALID_VALUE'
  | 'DATABASE_MISSING_REFERENCE'
  | 'DB_SCHEMA_NOT_READY'
  | 'DB_DEADLOCK'
  | 'DB_ACQUIRE_TIMEOUT'
  | 'DB_COMMAND_TIMEOUT'
  | 'DB_UNAVAILABLE';

/** Dependency failures are translated at the HTTP boundary, not by domain services. */
export class InfrastructureError extends Error {
  readonly code: InfrastructureErrorCode;

  constructor(code: InfrastructureErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'InfrastructureError';
    this.code = code;
  }
}
