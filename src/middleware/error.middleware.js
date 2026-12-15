import logger from "../utils/logger.utils.js";
import HttpException from "../utils/HttpException.utils.js";

// Express sends thrown errors from async route handlers here.
export default function errorMiddleware(error, req, res, next) {
  if (res.headersSent) return next(error);

  const status = error instanceof HttpException ? error.status :
    error.type === "entity.parse.failed" ? 400 :
    error.type === "entity.too.large" ? 413 : 500;

  if (status >= 500) logger.error("Request failed: " + (error.code ?? error.name));

  const message = status >= 500 ? "Internal server error" :
    status === 400 && error.type === "entity.parse.failed" ? "Invalid JSON" :
    status === 413 ? "Request body too large" : error.message;

  const response = { type: "error", status, message };
  if (error instanceof HttpException && error.details) response.details = error.details;
  res.status(status).json(response);
}
