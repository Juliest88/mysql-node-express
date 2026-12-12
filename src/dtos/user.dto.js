import { USER_PUBLIC_FIELDS } from '../models/user.model.js';

/** @typedef {import('../models/user.model.js').PublicUser} PublicUser */

/**
 * @typedef {PublicUser & { token: string }} UserSession
 */

/**
 * Projects a user record onto its safe public fields, stripping credentials and internal columns.
 * `null` and `undefined` are returned unchanged.
 *
 * @template {Record<string, unknown> | null | undefined} T
 * @param {T} user
 * @returns {T extends null | undefined ? T : PublicUser}
 */
export function toPublicUser(user) {
  if (user === null || user === undefined) {
    return /** @type {any} */ (user);
  }

  const entries = USER_PUBLIC_FIELDS.filter((field) => Object.hasOwn(user, field)).map((field) => [
    field,
    user[field],
  ]);

  return /** @type {any} */ (Object.fromEntries(entries));
}

/**
 * Builds an authenticated user session response payload.
 *
 * @param {Record<string, unknown>} user
 * @param {string} token
 * @returns {UserSession}
 */
export function toUserSession(user, token) {
  return { ...toPublicUser(user), token };
}
