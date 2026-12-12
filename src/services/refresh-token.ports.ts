import type {
  NewRefreshSession,
  RefreshResponse,
  RotatedRefreshSession,
} from './refresh-token.types.ts';

export interface RefreshSessions {
  issue(userId: number, authVersion: number): Promise<string>;
  revoke(refreshToken: string): Promise<void>;
  refresh(refreshToken: string): Promise<RefreshResponse>;
}

export interface RefreshRepository {
  issue(session: NewRefreshSession): Promise<void>;
  revoke(hash: Buffer): Promise<void>;
  rotate(hash: Buffer, replacementHash: Buffer): Promise<RotatedRefreshSession | null>;
}
