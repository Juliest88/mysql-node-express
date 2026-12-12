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

export type UpdateProfileInput = Partial<Pick<PublicUser, 'first_name' | 'last_name' | 'age'>>;

export interface ChangePasswordInput {
  current_password: string;
  password: string;
}
