import HttpException from "../utils/HttpException.utils.js";

export default function notFound(req, res, next) {
  next(new HttpException(404, "Endpoint not found"));
}
