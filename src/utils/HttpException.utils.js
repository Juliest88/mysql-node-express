export default class HttpException extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpException';
    this.status = status;
  }
}
