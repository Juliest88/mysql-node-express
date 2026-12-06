export function createErrorMiddleware(logger) {
  return (error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
    if (status >= 500) logger.error('Request failed', { code: error.code, name: error.name });
    res.status(status).json({ type: 'error', status, message: status >= 500 ? 'Internal server error' : error.type === 'entity.parse.failed' ? 'Invalid JSON' : error.message });
  };
}
