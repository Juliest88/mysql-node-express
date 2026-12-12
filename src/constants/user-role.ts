export const USER_ROLE = Object.freeze({
  ADMIN: 'Admin',
  MEMBER: 'SuperUser',
});

export const USER_ROLES = Object.freeze(Object.values(USER_ROLE));

export const isUserRole = (value: unknown): value is (typeof USER_ROLES)[number] =>
  (USER_ROLES as readonly unknown[]).includes(value);
