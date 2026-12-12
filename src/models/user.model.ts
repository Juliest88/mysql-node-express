import { USER_ROLE } from '../constants/user-role.ts';
import type { UserRole } from '../constants/user-role.types.ts';
import type { PublicUser } from './user.types.ts';

export const USER_PUBLIC_FIELDS = [
  'id',
  'username',
  'first_name',
  'last_name',
  'email',
  'role',
  'age',
  'created_at',
  'updated_at',
] as const satisfies readonly (keyof PublicUser)[];

/**
 * Checks whether a user holds at least one of the allowed roles (or passes when none are required).
 */
export function hasAnyRole(user: { role: UserRole }, roles: readonly string[]): boolean {
  return roles.length === 0 || roles.includes(user.role);
}

/**
 * Returns the default role assigned to newly registered users.
 */
export function registrationRole(): UserRole {
  return USER_ROLE.MEMBER;
}
