import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkSourceNames } from '../scripts/architecture/conventions.ts';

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

test('dependency port filenames use the plural suffix', () => {
  assert.deepEqual(
    checkSourceNames([
      'shared/ports/auth-metrics.ports.ts',
      'shared/middleware/rate-limit/rate-limit.ports.ts',
      'shared/middleware/rate-limit/rate-limit.types.ts',
      'shared/db/sql.ts',
    ]),
    [],
  );
  assert.equal(
    checkSourceNames([
      'shared/ports/auth-metrics.port.ts',
      'shared/middleware/rate-limit/rate-limit.port.ts',
    ]).length,
    2,
  );
});
