import { isInteger, isRecord, readRows } from '../../../shared/utils/database-results.ts';

interface RefreshRow {
  user_id: number;
  auth_version: number;
  family_id: Buffer;
  used: number;
}

export function first<T>(result: unknown, guard: (row: unknown) => row is T): T | undefined {
  return readRows(result, guard)[0];
}

export function ownerRow(row: unknown): row is { user_id: number } {
  return isRecord(row) && isInteger(row.user_id);
}

export function userRow(row: unknown): row is { id: number } {
  return isRecord(row) && isInteger(row.id);
}

export function versionRow(row: unknown): row is { auth_version: number } {
  return isRecord(row) && isInteger(row.auth_version);
}

export function familyRow(row: unknown): row is { family_id: Buffer } {
  return isRecord(row) && Buffer.isBuffer(row.family_id);
}

export function refreshRow(row: unknown): row is RefreshRow {
  return (
    isRecord(row) &&
    (row.used === 0 || row.used === 1) &&
    ownerRow(row) &&
    versionRow(row) &&
    familyRow(row)
  );
}
