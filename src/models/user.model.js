import { USER_ROLE, USER_ROLES } from '../constants/user-role.js';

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

export function isUserRole(role) {
  return USER_ROLES.includes(role);
}

export function hasAnyRole(user, roles) {
  return roles.length === 0 || roles.includes(user.role);
}

export function registrationRole() {
  return USER_ROLE.MEMBER;
}
