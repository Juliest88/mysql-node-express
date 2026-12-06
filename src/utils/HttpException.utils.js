export default class HttpException extends Error {
  constructor(status, message, details, options) {
    super(message, options);
    this.name = 'HttpException';
    this.status = status;

    if (details !== undefined) {
      this.details = details;
    }
  }
}
