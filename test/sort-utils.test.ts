import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareLexical } from '../scripts/utils/sort.utils.ts';

test('code-unit comparison preserves default string order independent of locale', () => {
  const values = ['z', 'A', 'a', '10', '2', '_', '/', '#', 'é', 'e', 'א', '😀', '', 'a'];
  assert.deepEqual([...values].sort(compareLexical), [...values].sort());
  assert.equal(compareLexical('a', 'a'), 0);
  assert.equal(compareLexical('A', 'a'), -1);
  assert.equal(compareLexical('a', 'A'), 1);
});
