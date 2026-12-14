import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareStrings } from '../scripts/utils/sort.utils.ts';

test('code-unit comparison preserves default string order independent of locale', () => {
  const values = ['z', 'A', 'a', '10', '2', '_', '/', '#', 'é', 'e', 'א', '😀', '', 'a'];
  assert.deepEqual([...values].sort(compareStrings), [...values].sort());
  assert.equal(compareStrings('a', 'a'), 0);
  assert.equal(compareStrings('A', 'a'), -1);
  assert.equal(compareStrings('a', 'A'), 1);
});
