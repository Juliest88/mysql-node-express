export type DomainErrorCode =
  | 'USER_NOT_FOUND'
  | 'USER_CONFLICT'
  | 'INVALID_USER_UPDATE'
  | 'LAST_ADMIN'
  | 'ADMIN_REQUIRED'
  | 'SELF_ADMIN_CHANGE'
  | 'INVALID_CREDENTIALS'
  | 'INVALID_REFRESH_TOKEN';

/** Application failures carry a stable code and a message safe for the intended boundary. */
export class DomainError extends Error {
  readonly code: DomainErrorCode;

  constructor(code: DomainErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'DomainError';
    this.code = code;
  }
}
