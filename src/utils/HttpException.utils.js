export default class HttpException extends Error {
  constructor(status, message, details) {
    super(message);
    this.name = "HttpException";
    this.status = status;
    this.details = details;
  }
}
