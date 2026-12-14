import { isInteger, isRecord } from '../utils/database-results.ts';

export type ColumnRow = { name: string };
export type RoleColumnRow = { type: string; defaultValue: string | null; nullable: string };

export interface IndexRow {
  Key_name: string;
  Column_name: string | null;
  Non_unique: number | string;
  Seq_in_index: number | string;
  Sub_part: number | string | null;
  Collation: string | null;
  Index_type: string;
  Visible: string;
}

export function isColumnRow(row: unknown): row is ColumnRow {
  return isRecord(row) && typeof row.name === 'string' && row.name.length > 0;
}

export function isRoleColumnRow(row: unknown): row is RoleColumnRow {
  return (
    isRecord(row) &&
    typeof row.type === 'string' &&
    (typeof row.defaultValue === 'string' || row.defaultValue === null) &&
    typeof row.nullable === 'string'
  );
}

function isIndexNumber(value: unknown): value is number | string {
  return (
    isInteger(value) ||
    (typeof value === 'string' && /^\d+$/.test(value) && isInteger(Number(value)))
  );
}

export function isIndexRow(row: unknown): row is IndexRow {
  return (
    isRecord(row) &&
    typeof row.Key_name === 'string' &&
    (typeof row.Column_name === 'string' || row.Column_name === null) &&
    isIndexNumber(row.Non_unique) &&
    Number(row.Non_unique) <= 1 &&
    isIndexNumber(row.Seq_in_index) &&
    Number(row.Seq_in_index) > 0 &&
    (row.Sub_part === null || (isIndexNumber(row.Sub_part) && Number(row.Sub_part) > 0)) &&
    (typeof row.Collation === 'string' || row.Collation === null) &&
    typeof row.Index_type === 'string' &&
    typeof row.Visible === 'string'
  );
}
