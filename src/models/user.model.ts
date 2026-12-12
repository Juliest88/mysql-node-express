import type { UserRole } from '../constants/user-role.ts';
import { USER_ROLE, USER_ROLES } from '../constants/user-role.ts';

export interface PublicUser {
  id: number;
  username: string;
  first_name: string;
  last_name: string;
  email: string;
  role: UserRole;
  age: number;
  created_at?: Date | string;
  updated_at?: Date | string;
}

export type AuthUserRecord = PublicUser & { auth_version: number };

export type UserCredentialsRecord = AuthUserRecord & { password: string };

export interface CreateUserInput {
  username: string;
  password: string;
  first_name: string;
  last_name: string;
  email: string;
  age?: number;
}

export interface UpdateUserInput {
  username?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  role?: UserRole;
  age?: number;
  password?: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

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
] as const satisfies readonly (keyof PublicUser)[]);

/**
 * Type guard verifying whether an arbitrary value is a valid user role.
 *
 */
export function isUserRole(role: unknown): role is UserRole {
  return (USER_ROLES as readonly unknown[]).includes(role);
}

/**
 * Checks whether a user holds at least one of the allowed roles (or passes when none are required).
 *
 */
export function hasAnyRole(user: { role: UserRole }, roles: readonly string[]): boolean {
  return roles.length === 0 || roles.includes(user.role);
}

/**
 * Returns the default role assigned to newly registered users.
 *
 */
export function registrationRole(): UserRole {
  return USER_ROLE.MEMBER;
}
