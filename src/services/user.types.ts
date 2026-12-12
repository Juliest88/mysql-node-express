import type { PublicUser, UpdateUserInput, UserSession } from '../models/user.types.ts';

export type UserId = number | string;

export interface UserPage {
  limit: number;
  after: number;
}

export type UserChanges = UpdateUserInput & { confirm_password?: unknown };

export interface RegistrationMessage {
  message: string;
}

export type RegistrationResult = PublicUser | RegistrationMessage;
export type LoginResult = UserSession & { refresh_token?: string };
