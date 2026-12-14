import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkSourceArchitecture, readGraph } from '../scripts/architecture/architecture.ts';

const cli = fileURLToPath(
  new URL('./node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url),
);
const config = fileURLToPath(new URL('./depcruise.cjs', import.meta.url));

function evaluate(files) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-architecture-parity-'));
  try {
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(
      join(root, 'tsconfig.json'),
      '{"compilerOptions":{"module":"NodeNext","verbatimModuleSyntax":true},"include":["src/**/*.ts"]}',
    );
    for (const [name, source] of Object.entries(files)) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, source.replaceAll('<fixture-root>', root));
    }

    const old = checkSourceArchitecture(readGraph(join(root, 'src')));
    const result = spawnSync(process.execPath, [cli, '--config', config, '-T', 'json', 'src'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.ifError(result.error);
    assert.ok(result.stdout, result.stderr);
    const { summary } = JSON.parse(result.stdout);
    const rules = summary.violations.map((violation) => violation.rule.name);
    assert.equal(result.status, 0, result.stderr);
    return { old, rules };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const controller = 'src/modules/users/controllers/user.controller.ts';
const port = 'src/modules/users/services/user.ports.ts';

const cases = [
  {
    name: 'app may assemble HTTP modules and HTTP may mount routes',
    files: {
      'src/app.ts': "import './http/user-api.ts';",
      'src/http/user-api.ts': "import '../modules/users/routes/user.route.ts';",
      'src/modules/users/routes/user.route.ts': 'export {};',
    },
  },
  {
    name: 'HTTP assembly cannot import database adapters',
    files: {
      'src/http/user-api.ts': "import '../shared/db/index.ts';",
      'src/shared/db/index.ts': 'export {};',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-http',
  },
  {
    name: 'HTTP assembly may use application contracts as types',
    files: {
      'src/http/probes.ts':
        "import type { Options } from '../app.types.ts'; export type Probe = Options;",
      'src/app.types.ts': 'export type Options = string;',
    },
  },
  {
    name: 'feature controllers cannot import HTTP assembly',
    files: {
      [controller]: "import '../../../http/user-api.ts';",
      'src/http/user-api.ts': 'export {};',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-controllers',
  },

  {
    name: 'server can use bootstrap and bootstrap can compose application',
    files: {
      'src/server.ts': "import './bootstrap/build-app.ts';",
      'src/bootstrap/build-app.ts': "import '../composition.ts';",
      'src/composition.ts': 'export {};',
    },
  },
  {
    name: 'application layers cannot import bootstrap internals',
    files: {
      'src/app.ts': "import './bootstrap/build-app.ts';",
      'src/bootstrap/build-app.ts': 'export {};',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-app-ts',
  },
  {
    name: 'bootstrap can use database type contracts',
    files: {
      'src/bootstrap/bootstrap.types.ts':
        "import type { Database } from '../shared/db/index.ts'; export type Client = Database;",
      'src/shared/db/index.ts': 'export type Database = string;',
    },
  },
  {
    name: 'bootstrap cannot use the database contract as a runtime import',
    files: {
      'src/bootstrap/build-app.ts': "import '../shared/db/index.ts';",
      'src/shared/db/index.ts': 'export {};',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-bootstrap',
  },

  {
    name: 'application database adapter cannot import migration internals',
    files: {
      'src/shared/db/index.ts': "import './migrate.execute.ts';",
      'src/shared/db/migrate.execute.ts': 'export {};',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'migration-boundary',
  },
  {
    name: 'migration modules may import their own internals',
    files: {
      'src/shared/db/migrate.ts': "import './migrate.execute.ts';",
      'src/shared/db/migrate.execute.ts': 'export {};',
    },
  },

  {
    name: 'explicit type imports and type queries can use the public contract',
    files: {
      [controller]:
        "import type { User } from '../services/user.ports.ts'; export type View = User | import('../services/user.ports.ts').User;",
      [port]: 'export type User = string;',
    },
  },
  {
    name: 'a runtime import cannot use a type-only exception',
    files: {
      [controller]: "import { user } from '../services/user.ports.ts'; export const view = user;",
      [port]: 'export const user = 1;',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-controllers',
  },
  {
    name: 'a type query cannot import a private repository type across layers',
    files: {
      [controller]: "export type View = import('../repositories/private.ts').Secret;",
      'src/modules/users/repositories/private.ts': 'export type Secret = string;',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-controllers-types',
  },
  {
    name: 'a runtime cycle is rejected',
    files: {
      'src/shared/utils/one.ts': "import './two.ts';",
      'src/shared/utils/two.ts': "import './one.ts';",
    },
    diagnostic: /Circular dependency/,
    rule: 'no-runtime-cycles',
  },
  {
    name: 'a cycle involving only type imports is not a runtime cycle',
    files: {
      'src/shared/utils/one.ts':
        "import type { Two } from './two.ts'; export interface One { two?: Two }",
      'src/shared/utils/two.ts':
        "import type { One } from './one.ts'; export interface Two { one?: One }",
    },
  },
  {
    name: 'a reverse type edge does not complete a runtime cycle',
    files: {
      'src/shared/utils/one.ts': "import './two.ts'; export type One = string;",
      'src/shared/utils/two.ts': "export type Two = import('./one.ts').One;",
    },
  },
  {
    name: 'a type alias cannot hide a runtime import of the same module',
    files: {
      [controller]:
        "import type { User } from '../services/user.ports.ts'; import { user } from '../services/user.ports.ts'; export type View = User; export const value = user;",
      [port]: 'export type User = string; export const user = 1;',
    },
    diagnostic: /Forbidden dependency/,
    rule: 'layer-controllers',
  },
  {
    name: 'domain models may not import filesystem APIs',
    files: {
      'src/shared/models/example.ts':
        "import { readFile } from 'node:fs/promises'; export const read = readFile;",
    },
    diagnostic: /Forbidden package/,
    rule: 'packages-models',
  },
  {
    name: 'a missing local module is rejected',
    files: { 'src/shared/utils/one.ts': "import './missing.ts';" },
    diagnostic: /Unresolved import/,
    rule: 'no-unresolved',
  },
  {
    name: 'an unregistered module may not introduce dependencies',
    files: {
      'src/unregistered.ts': "import './shared/utils/one.ts';",
      'src/shared/utils/one.ts': 'export {};',
    },
    diagnostic: /Unregistered architectural layer/,
    rule: 'unregistered-layer',
  },
  {
    name: 'application code cannot import a file outside src',
    files: {
      'src/shared/utils/one.ts': "import '../../../outside.ts';",
      'outside.ts': 'export {};',
    },
    diagnostic: /outside src/,
    rule: 'no-imports-outside-src',
  },
];

for (const { name, files, diagnostic, rule } of cases) {
  test(name, () => {
    const { old, rules } = evaluate(files);
    if (diagnostic) {
      assert.match(old.join('\n'), diagnostic);
      assert.ok(rules.includes(rule), `Missing rule ${rule}: ${rules.join(', ')}`);
    } else {
      assert.deepEqual(old, []);
      assert.deepEqual(rules, []);
    }
  });
}

const probes = [
  [
    'inline type syntax',
    {
      [controller]:
        "import { type User } from '../services/user.ports.ts'; export type View = User;",
      [port]: 'export type User = string;',
    },
    /Forbidden dependency/,
  ],
  [
    'computed dynamic import',
    {
      'src/shared/utils/one.ts': 'export const load = (name: string) => import(name);',
    },
    /Non-literal module import/,
  ],
  [
    'computed require',
    {
      'src/shared/utils/one.ts': 'export const load = (name: string) => require(name);',
    },
    /Non-literal module import/,
  ],
  [
    'absolute source path',
    {
      'src/shared/utils/one.ts': "import '<fixture-root>/src/shared/utils/two.ts';",
      'src/shared/utils/two.ts': 'export {};',
    },
    /Absolute source import/,
  ],
  [
    'unknown layer without imports',
    {
      'src/unregistered.ts': 'export const value = 1;',
    },
    /Unregistered architectural layer/,
  ],
];

for (const [name, files, diagnostic] of probes) {
  test(`shadow gap probe: ${name}`, (t) => {
    const { old, rules } = evaluate(files);
    assert.match(old.join('\n'), diagnostic);
    t.diagnostic(
      rules.length
        ? `Dependency Cruiser rejected it: ${rules.join(', ')}`
        : 'Detected only by the existing scanner',
    );
  });
}
