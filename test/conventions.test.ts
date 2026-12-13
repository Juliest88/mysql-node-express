import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkSourceNames } from '../scripts/conventions.ts';

test('source conventions accept consistent role suffixes and reject inconsistent filenames', () => {
  assert.deepEqual(
    checkSourceNames([
      'shared/constants/http.constants.ts',
      'users/constants/role.types.ts',
      'app.ts',
      'users/user.repository.ts',
    ]),
    [],
  );
  assert.equal(checkSourceNames(['users/constants/role.ts', 'users/UserService.ts']).length, 2);
});
