import type { UpdateUserInput } from '../models/user.types.ts';

export type UserId = number;

export interface UserPage {
  limit: number;
  after: number;
}

export type UserChanges = UpdateUserInput & { confirm_password?: unknown };

export interface PasswordSnapshot {
  password: string;
  auth_version: number;
}
