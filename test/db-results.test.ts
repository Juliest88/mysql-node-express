import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isInteger, isRecord, readCount, readRows } from '../src/shared/utils/database-results.ts';

test('persistence decoders reject malformed results and accept empty rows', () => {
  const guard = (row: unknown): row is { id: number } => isRecord(row) && isInteger(row.id);
  assert.deepEqual(readRows([], guard), []);
  assert.deepEqual(readRows([{ id: 1 }], guard), [{ id: 1 }]);
  for (const result of [null, {}, [{ id: '1' }], [{ id: -1 }], [null]]) {
    assert.throws(() => readRows(result, guard), TypeError);
  }
  assert.equal(readCount({ affectedRows: 0 }, 'affectedRows'), 0);
  assert.equal(readCount({ insertId: 42 }, 'insertId'), 42);
  for (const result of [null, [], {}, { affectedRows: '1' }, { affectedRows: -1 }]) {
    assert.throws(() => readCount(result, 'affectedRows'), TypeError);
  }
});
