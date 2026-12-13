/** Decode driver results at the persistence boundary, without leaking driver types. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function readRows<T>(result: unknown, guard: (row: unknown) => row is T): T[] {
  if (!Array.isArray(result) || !result.every(guard)) {
    throw new TypeError('Unexpected database row result');
  }
  return result;
}

export function readCount(result: unknown, field: 'affectedRows' | 'insertId'): number {
  if (!isRecord(result) || !isInteger(result[field])) {
    throw new TypeError('Unexpected database write result');
  }
  return result[field];
}
