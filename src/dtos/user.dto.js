import { USER_PUBLIC_FIELDS } from '../models/user.model.js';

export function toPublicUser(user) {
  if (user === null || user === undefined) return user;

  return Object.fromEntries(
    USER_PUBLIC_FIELDS.filter((field) => Object.hasOwn(user, field)).map((field) => [
      field,
      user[field],
    ]),
  );
}

export function toUserSession(user, token) {
  return { ...toPublicUser(user), token };
}
