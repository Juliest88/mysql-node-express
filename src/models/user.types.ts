import type { UserRole } from '../constants/user-role.types.ts';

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

export type UserSession = PublicUser & { token: string };
