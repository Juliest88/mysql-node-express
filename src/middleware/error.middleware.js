/**
 * @typedef {object} HttpLikeError
 * @property {unknown} [status]
 * @property {unknown} [statusCode]
 * @property {unknown} [type]
 * @property {unknown} [message]
 * @property {unknown} [name]
 * @property {unknown} [code]
 * @property {unknown} [details]
 */

/**
 * @typedef {object} ErrorLogger
 * @property {(message: string, meta?: Record<string, unknown>) => void} error
 */

/**
 * @typedef {object} ErrorResponseBody
 * @property {'error'} type
 * @property {number} status
 * @property {string} message
 * @property {unknown[]} [details]
 */

/** @typedef {import('express').Request & { requestId?: string }} ErrorRequest */

export const MAX_ERROR_DETAILS = 20;

/** @type {Readonly<Record<string, string>>} */
const CLIENT_ERROR_OVERRIDES = Object.freeze({
  'entity.parse.failed': 'Invalid JSON',
  'entity.too.large': 'Request payload too large',
});

/**
 * Resolves a valid HTTP error status code (400–599), defaulting to 500.
 *
 * @param {HttpLikeError | null | undefined} error
 * @returns {number}
 */
function resolveStatus(error) {
  const status = error?.status ?? error?.statusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 500;
}

/**
 * Selects a safe, client-facing error message without leaking internal 5xx details.
 *
 * @param {HttpLikeError | null | undefined} error
 * @param {number} status
 * @returns {string}
 */
function resolveClientMessage(error, status) {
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
 * @param {HttpLikeError | null | undefined} error
 * @param {number} status
 * @returns {ErrorResponseBody}
 */
function buildErrorResponse(error, status) {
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
 * @param {ErrorLogger} logger
 * @returns {(error: HttpLikeError, req: ErrorRequest, res: import('express').Response, next: import('express').NextFunction) => void}
 */
export function createErrorMiddleware(logger) {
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
