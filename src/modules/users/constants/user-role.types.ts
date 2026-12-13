import type { USER_ROLES } from './user-role.constants.ts';

export type UserRole = (typeof USER_ROLES)[number];
