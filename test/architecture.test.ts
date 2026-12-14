import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { checkSourceArchitecture, readGraph } from '../scripts/architecture/architecture.ts';

function checkFixture(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-architecture-'));
  try {
    for (const [name, source] of Object.entries(files)) {
      const file = join(root, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, source);
    }
    return checkSourceArchitecture(readGraph(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('layer rules apply to type imports, re-exports, and import type queries', () => {
  assert.deepEqual(
    checkFixture({
      'models/core.ts': `
        import type { Request } from 'express';
        import type { Secret } from '../infrastructure/private.ts';
        export type { Token } from '../services/auth.ports.ts';
        type Missing = import('./missing.ts').Shape;
      `,
      'infrastructure/private.ts': 'export type Secret = string;',
      'services/auth.ports.ts': 'export type Token = string;',
    }),
    [
      'Forbidden dependency: models/core.ts -> infrastructure/private.ts',
      'Forbidden dependency: models/core.ts -> services/auth.ports.ts',
      'Forbidden package in models: models/core.ts -> express',
      'Unresolved import: models/core.ts -> ./missing.ts',
    ],
  );
});

test('public inward type contracts are allowed without creating runtime cycles', () => {
  assert.deepEqual(
    checkFixture({
      'modules/users/controllers/users.ts':
        "export type { UseCase } from '../services/user.ports.ts';",
      'modules/users/services/user.ports.ts':
        "import type { User } from './user.types.ts'; export type UseCase = User;",
      'modules/users/services/user.types.ts':
        "export type User = { run?: import('./user.ports.ts').UseCase };",
    }),
    [],
  );
});

test('a runtime or inline type import cannot use a type-only exception', () => {
  assert.deepEqual(
    checkFixture({
      'modules/users/controllers/users.ts':
        "import { type UseCase } from '../services/user.ports.ts';",
      'modules/users/services/user.ports.ts': 'export type UseCase = string;',
    }),
    [
      'Forbidden dependency: modules/users/controllers/users.ts -> modules/users/services/user.ports.ts',
    ],
  );
});

test('feature folders preserve layer boundaries for runtime imports and contracts', () => {
  const issues = checkFixture({
    'modules/auth/routes/auth.route.ts':
      "import type { Payload } from '../controllers/auth.controller.ts';",
    'modules/auth/controllers/auth.controller.ts':
      "import '../../users/repositories/user.repository.ts'; export type Payload = string;",
    'modules/users/repositories/user.repository.ts':
      "import type { Reader } from '../../auth/services/auth.ports.ts';",
    'modules/auth/services/auth.ports.ts': 'export type Reader = string;',
    'shared/models/error.ts': "import '../db/index.ts';",
    'shared/db/index.ts': 'export const db = {};',
  });

  assert.deepEqual(issues.sort(), [
    'Forbidden dependency: modules/auth/controllers/auth.controller.ts -> modules/users/repositories/user.repository.ts',
    'Forbidden dependency: shared/models/error.ts -> shared/db/index.ts',
  ]);
});

test('SQL builder is the only repository runtime database dependency', () => {
  assert.deepEqual(
    checkFixture({
      'modules/users/repositories/user.repository.ts':
        "import { sql } from '../../../shared/db/sql.ts'; export const statement = sql;",
      'shared/db/sql.ts': 'export const sql = 1;',
    }),
    [],
  );
  assert.deepEqual(
    checkFixture({
      'modules/users/repositories/user.repository.ts':
        "import mysql from 'mysql2/promise'; import '../../../shared/db/migrate.ts';",
      'shared/db/migrate.ts': 'export const migrate = 1;',
    }),
    [
      'Forbidden dependency: modules/users/repositories/user.repository.ts -> shared/db/migrate.ts',
      'Forbidden package in repositories: modules/users/repositories/user.repository.ts -> mysql2/promise',
    ],
  );
});
