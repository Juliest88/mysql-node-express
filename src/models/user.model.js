import { USER_ROLE, USER_ROLES } from '../constants/user-role.js';

/** @typedef {import('../constants/user-role.js').UserRole} UserRole */

export const USER_PUBLIC_FIELDS = Object.freeze([
  'id',
  'username',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
  'created_at',
  'updated_at',
]);

/**
 * Type guard verifying whether an arbitrary value is a valid user role.
 *
 * @param {unknown} role
 * @returns {role is UserRole}
 */
export function isUserRole(role) {
  return /** @type {readonly unknown[]} */ (USER_ROLES).includes(role);
}

/**
 * Checks whether a user holds at least one of the allowed roles (or passes when none are required).
 *
 * @param {{ role: UserRole }} user
 * @param {readonly string[]} roles
 * @returns {boolean}
 */
export function hasAnyRole(user, roles) {
  return roles.length === 0 || roles.includes(user.role);
}

/**
 * Returns the default role assigned to newly registered users.
 *
 * @returns {UserRole}
 */
export function registrationRole() {
  return USER_ROLE.MEMBER;
}
