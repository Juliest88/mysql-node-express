export default class HttpException extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, message: string, details?: unknown, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HttpException';

    this.status = status;

    if (details !== undefined) {
      this.details = details;
    }
  }
}
