import HttpException from '../utils/HttpException.utils.js';

/** @typedef {ReturnType<typeof import('../services/refresh-token.service.js').createRefreshTokenService>} RefreshService */

// 43 base64url characters (32 random bytes, unpadded)
const REFRESH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * @param {unknown} token
 * @returns {string}
 * @throws {HttpException} 400 if the token is missing or malformed
 */
function parseRefreshToken(token) {
  if (typeof token !== 'string' || !REFRESH_TOKEN_PATTERN.test(token)) {
    throw new HttpException(400, 'A valid refresh_token is required');
  }
  return token;
}

/**
 * @param {RefreshService} service
 * @returns {import('express').RequestHandler}
 */
export function createRefreshController(service) {
  return async (req, res) => {
    const token = parseRefreshToken(req.body?.refresh_token);
    res.json(await service.refresh(token));
  };
}
