export interface RefreshResponse {
  token: string;
  refresh_token: string;
}

export interface NewRefreshSession {
  hash: Buffer;
  family: Buffer;
  userId: number;
  authVersion: number;
  lifetimeSeconds: number;
}

export interface RotatedRefreshSession {
  userId: number;
  authVersion: number;
}
