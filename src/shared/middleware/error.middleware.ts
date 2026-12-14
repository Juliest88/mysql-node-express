import type { NextFunction, Request, Response } from 'express';

import {
  InfrastructureError,
  type InfrastructureErrorCode,
} from '../errors/infrastructure-error.ts';
import { DomainError, type DomainErrorCode } from '../models/domain-error.ts';
import { safeErrorDiagnostics } from '../utils/error-diagnostics.utils.ts';
import HttpException from '../utils/http-exception.utils.ts';

interface HttpLikeError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
  message?: unknown;
  name?: unknown;
  code?: unknown;
  details?: unknown;
}

interface ErrorLogger {
  error: (message: string, meta?: Record<string, unknown>) => void;
}

interface ErrorResponseBody {
  type: 'error';
  status: number;
  message: string;
  details?: unknown[];
}

type ErrorRequest = Request & { requestId?: string };

type ExpressErrorMiddleware = (
  error: HttpLikeError,
  req: ErrorRequest,
  res: Response,
  next: NextFunction,
) => void;

export const MAX_ERROR_DETAILS = 20;

const DOMAIN_STATUS = {
  USER_NOT_FOUND: 404,
  USER_CONFLICT: 409,
  INVALID_USER_UPDATE: 400,
  LAST_ADMIN: 409,
  ADMIN_REQUIRED: 403,
  SELF_ADMIN_CHANGE: 409,
  INVALID_CREDENTIALS: 401,
  INVALID_REFRESH_TOKEN: 401,
} as const satisfies Record<DomainErrorCode, number>;

const INFRASTRUCTURE_STATUS = {
  DATABASE_CONFLICT: 409,
  DATABASE_INVALID_VALUE: 422,
  DATABASE_MISSING_REFERENCE: 422,
  DB_SCHEMA_NOT_READY: 503,
  DB_DEADLOCK: 503,
  DB_ACQUIRE_TIMEOUT: 503,
  DB_COMMAND_TIMEOUT: 503,
  DB_UNAVAILABLE: 503,
} as const satisfies Record<InfrastructureErrorCode, number>;

/**
 * Resolves a valid HTTP error status code (400–599), defaulting to 500.
 */
function resolveStatus(error: HttpLikeError | null | undefined): number {
  if (error instanceof DomainError) return DOMAIN_STATUS[error.code];
  if (error instanceof InfrastructureError) return INFRASTRUCTURE_STATUS[error.code];
  const status = error?.status ?? error?.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 500;
}

/**
 * A status code alone does not make an external error message safe to return.
 */
function resolveClientMessage(error: HttpLikeError | null | undefined, status: number): string {
  if (status === 503) return 'Service unavailable';
  if (status >= 500) return 'Internal server error';
  if (error?.type === 'entity.parse.failed') return 'Invalid JSON';
  if (error?.type === 'entity.too.large') return 'Request payload too large';
  if (
    error instanceof HttpException ||
    error instanceof DomainError ||
    error instanceof InfrastructureError
  ) {
    return error.message || 'Request failed';
  }
  return 'Request failed';
}

/**
 * Builds the standardized JSON error payload returned to clients.
 */
function buildErrorResponse(
  error: HttpLikeError | null | undefined,
  status: number,
): ErrorResponseBody {
  return {
    type: 'error',
    status,
    message: resolveClientMessage(error, status),
    ...(status < 500 &&
      error instanceof HttpException &&
      Array.isArray(error.details) && { details: error.details.slice(0, MAX_ERROR_DETAILS) }),
  };
}

/** Writes a standardized error response without logging it again. */
export function sendErrorResponse(
  res: Response,
  error: HttpLikeError | null | undefined,
  status = resolveStatus(error),
): void {
  res.status(status).json(buildErrorResponse(error, status));
}

/**
 * Creates the terminal Express error-handling middleware.
 */
export function createErrorMiddleware(logger: ErrorLogger): ExpressErrorMiddleware {
  return function errorMiddleware(error, req, res, next) {
    if (res.headersSent) {
      return next(error);
    }

    const status = resolveStatus(error);

    if (status >= 500) {
      logger.error('Request failed', {
        method: req.method,
        requestId: req.requestId,
        status,
        ...safeErrorDiagnostics(error),
      });
    }

    sendErrorResponse(res, error, status);
  };
}
