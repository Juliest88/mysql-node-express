export type UserId = number;

export interface UserPage {
  limit: number;
  after: number;
}

export interface PasswordSnapshot {
  password: string;
  auth_version: number;
}
