export const USER_ROLE = Object.freeze({ ADMIN: 'Admin', MEMBER: 'SuperUser' });
export const USER_ROLES = Object.freeze(Object.values(USER_ROLE));

/** @typedef {typeof USER_ROLE[keyof typeof USER_ROLE]} UserRole */
