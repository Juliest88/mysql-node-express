import { toPublicUser } from '../../users/dtos/user.dto.ts';
import type { PublicUser } from '../../users/models/user.types.ts';
import type { UserSession } from '../services/auth.types.ts';

/**
 * Builds an authenticated user session response payload.
 */
export function toUserSession(user: PublicUser, token: string): UserSession {
  return { ...toPublicUser(user), token };
}
