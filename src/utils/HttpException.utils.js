export default class HttpException extends Error {
  /**
   * @param {number} status
   * @param {string} message
   * @param {unknown} [details]
   * @param {ErrorOptions} [options]
   */
  constructor(status, message, details, options) {
    super(message, options);
    this.name = 'HttpException';

    /** @type {number} */
    this.status = status;

    if (details !== undefined) {
      /** @type {unknown} */
      this.details = details;
    }
  }
}
