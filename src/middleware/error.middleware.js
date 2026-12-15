import logger from "../utils/logger.utils.js";
import HttpException from "../utils/HttpException.utils.js";

// Express sends thrown errors from async route handlers here.
export default function errorMiddleware(error, req, res, next) {
  if (res.headersSent) return next(error);

  let status = 500;
  let message = "Internal server error";

  if (error instanceof HttpException) {
    status = error.status;
    message = error.message;
  } else if (error.type === "entity.parse.failed") {
    status = 400;
    message = "Invalid JSON";
  } else if (error.type === "entity.too.large") {
    status = 413;
    message = "Request body too large";
  } else if (error.status === 415) {
    status = 415;
    message = "Unsupported encoding or media type";
  }

  if (status >= 500) {
    logger.error("Request failed: " + (error.code ?? error.name));
    message = "Internal server error";
  }

  const response = { type: "error", status, message };
  if (status < 500 && error instanceof HttpException && error.details) {
    response.details = error.details;
  }
  res.status(status).json(response);
}
