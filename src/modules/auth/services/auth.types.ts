import type { PublicUser } from '../../users/models/user.types.ts';

export interface TokenClaims {
  user_id?: number | string;
  id?: number | string;
  sub?: number | string;
  av?: number;
}

export type AuthUserRecord = PublicUser & { auth_version: number };

export type UserCredentialsRecord = AuthUserRecord & { password: string };

export interface LoginInput {
  email: string;
  password: string;
}

export type UserSession = PublicUser & { token: string };

export type LoginResult = UserSession & { refresh_token: string };
