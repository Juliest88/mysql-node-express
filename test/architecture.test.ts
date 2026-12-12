import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { checkSourceArchitecture, readGraph } from '../scripts/architecture.ts';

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
      'controllers/users.ts': "export type { UseCase } from '../services/user.ports.ts';",
      'services/user.ports.ts':
        "import type { User } from './user.types.ts'; export type UseCase = User;",
      'services/user.types.ts': "export type User = { run?: import('./user.ports.ts').UseCase };",
    }),
    [],
  );
});

test('a runtime or inline type import cannot use a type-only exception', () => {
  assert.deepEqual(
    checkFixture({
      'controllers/users.ts': "import { type UseCase } from '../services/user.ports.ts';",
      'services/user.ports.ts': 'export type UseCase = string;',
    }),
    ['Forbidden dependency: controllers/users.ts -> services/user.ports.ts'],
  );
});
