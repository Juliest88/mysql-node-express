import type { PublicUser, UpdateUserInput } from '../models/user.types.ts';

export type UserId = number;

export interface UserPage {
  limit: number;
  after: number;
}

export type UserChanges = UpdateUserInput & { confirm_password?: unknown };

export interface RegistrationMessage {
  message: string;
}

export type RegistrationResult = PublicUser | RegistrationMessage;
