import type { NextFunction, Request, Response } from 'express';
export interface HttpLikeError {
  status?: unknown;
  statusCode?: unknown;
  type?: unknown;
  message?: unknown;
  name?: unknown;
  code?: unknown;
  details?: unknown;
}

export interface ErrorLogger {
  error: (message: string, meta?: Record<string, unknown>) => void;
}

export interface ErrorResponseBody {
  type: 'error';
  status: number;
  message: string;
  details?: unknown[];
}

export type ErrorRequest = Request & { requestId?: string };

export const MAX_ERROR_DETAILS = 20;

const CLIENT_ERROR_OVERRIDES: Readonly<Record<string, string>> = Object.freeze({
  'entity.parse.failed': 'Invalid JSON',
  'entity.too.large': 'Request payload too large',
});

/**
 * Resolves a valid HTTP error status code (400–599), defaulting to 500.
 *
 */
function resolveStatus(error: HttpLikeError | null | undefined): number {
  const status = error?.status ?? error?.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 500;
}

/**
 * Selects a safe, client-facing error message without leaking internal 5xx details.
 *
 */
function resolveClientMessage(error: HttpLikeError | null | undefined, status: number): string {
  if (status === 503) return 'Service unavailable';
  if (status >= 500) return 'Internal server error';
  if (typeof error?.type === 'string' && CLIENT_ERROR_OVERRIDES[error.type]) {
    return CLIENT_ERROR_OVERRIDES[error.type];
  }
  return typeof error?.message === 'string' && error.message.length > 0
    ? error.message
    : 'Request failed';
}

/**
 * Builds the standardized JSON error payload returned to clients.
 *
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
      Array.isArray(error?.details) && { details: error.details.slice(0, MAX_ERROR_DETAILS) }),
  };
}

/**
 * Creates the terminal Express error-handling middleware.
 *
 */
export function createErrorMiddleware(
  logger: ErrorLogger,
): (error: HttpLikeError, req: ErrorRequest, res: Response, next: NextFunction) => void {
  return function errorMiddleware(error, req, res, next) {
    if (res.headersSent) {
      return next(error);
    }

    const status = resolveStatus(error);

    if (status >= 500) {
      logger.error('Request failed', {
        method: req.method,
        requestId: req.requestId,
        name: error?.name,
        code: error?.code,
      });
    }

    res.status(status).json(buildErrorResponse(error, status));
  };
}
