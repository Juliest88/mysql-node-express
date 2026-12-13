import { isInteger, isRecord } from '../../../shared/utils/database-results.ts';
import type { AuthUserRecord, UserCredentialsRecord } from '../../auth/services/auth.types.ts';
import { isUserRole } from '../constants/user-role.constants.ts';
import type { PublicUser } from '../models/user.types.ts';
import type { PasswordSnapshot } from '../services/user.types.ts';

export function publicRow(row: unknown): row is PublicUser {
  return (
    isRecord(row) &&
    isInteger(row.id) &&
    typeof row.username === 'string' &&
    typeof row.first_name === 'string' &&
    typeof row.last_name === 'string' &&
    typeof row.email === 'string' &&
    isUserRole(row.role) &&
    isInteger(row.age) &&
    (row.created_at === undefined ||
      row.created_at instanceof Date ||
      typeof row.created_at === 'string') &&
    (row.updated_at === undefined ||
      row.updated_at instanceof Date ||
      typeof row.updated_at === 'string')
  );
}

export function passwordRow(row: unknown): row is PasswordSnapshot {
  return isRecord(row) && typeof row.password === 'string' && isInteger(row.auth_version);
}

export function authRow(row: unknown): row is AuthUserRecord {
  return publicRow(row) && isRecord(row) && isInteger(row.auth_version);
}

export function credentialsRow(row: unknown): row is UserCredentialsRecord {
  return authRow(row) && passwordRow(row);
}
