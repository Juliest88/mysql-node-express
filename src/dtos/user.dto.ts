import { USER_PUBLIC_FIELDS } from '../models/user.model.ts';
import type { PublicUser, UserSession } from '../models/user.types.ts';

type PublicKey = (typeof USER_PUBLIC_FIELDS)[number];
type PublicProjection<T> = T extends null | undefined ? T : Pick<T, Extract<keyof T, PublicKey>>;

/**
 * Projects a user record onto its safe public fields, stripping credentials and internal columns.
 * `null` and `undefined` are returned unchanged.
 */
export function toPublicUser<T extends object | null | undefined>(user: T): PublicProjection<T>;
export function toPublicUser(user: object | null | undefined): object | null | undefined {
  if (user === null || user === undefined) return user;

  const record = user as Record<string, unknown>;
  return Object.fromEntries(
    USER_PUBLIC_FIELDS.filter((field) => Object.hasOwn(record, field)).map((field) => [
      field,
      record[field],
    ]),
  );
}

/**
 * Builds an authenticated user session response payload.
 */
export function toUserSession(user: PublicUser, token: string): UserSession {
  return { ...toPublicUser(user), token };
}
