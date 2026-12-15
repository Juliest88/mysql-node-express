import logger from '../utils/logger.utils.js';

function errorMiddleware(error, req, res, next) {
    let { status = 500, message, data } = error;

    if (!Number.isInteger(status) || status < 400 || status > 599) status = 500;
    logger.error(`[Error] ${status} ${error.name ?? 'Error'}`);

    // If status code is 500 - change the message to Internal server error
    message = status >= 500 ? 'Internal server error' : status === 409 ? 'Account conflicts with an existing record' : status === 422 ? 'Invalid database value' : message || 'Request failed';

    error = {
        type: 'error',
        status,
        message,
        // Removed data to prevent sensitive information leakage
    }

    res.status(status).send(error);
}

export default errorMiddleware;
/*
{
    type: 'error',
    status: 404,
    message: 'Not Found',
}
*/