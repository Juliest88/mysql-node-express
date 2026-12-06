const CLIENT_ERROR_OVERRIDES = {
  'entity.parse.failed': 'Invalid JSON',
  'entity.too.large': 'Request payload too large',
};

function resolveStatus(error) {
  const status = error?.status ?? error?.statusCode;
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : 500;
}

function resolveClientMessage(error, status) {
  if (status >= 500) return 'Internal server error';
  if (error?.type && CLIENT_ERROR_OVERRIDES[error.type]) {
    return CLIENT_ERROR_OVERRIDES[error.type];
  }
  return typeof error?.message === 'string' && error.message.length > 0
    ? error.message
    : 'Request failed';
}

export function createErrorMiddleware(logger) {
  return function errorMiddleware(error, req, res, next) {
    if (res.headersSent) {
      return next(error);
    }

    const status = resolveStatus(error);

    if (status >= 500) {
      logger.error('Request failed', {
        method: req.method,
        path: req.originalUrl ?? req.url,
        name: error?.name,
        code: error?.code,
        message: error?.message,
        stack: error?.stack,
      });
    }

    const body = {
      type: 'error',
      status,
      message: resolveClientMessage(error, status),
      ...(status < 500 && Array.isArray(error?.details) && { details: error.details }),
    };

    res.status(status).json(body);
  };
}
