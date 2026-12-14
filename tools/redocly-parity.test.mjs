import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { inspectApiPreflight } from '../scripts/api/api-preflight.ts';

const cli = fileURLToPath(new URL('./node_modules/@redocly/cli/bin/cli.js', import.meta.url));
const config = fileURLToPath(new URL('./redocly.yaml', import.meta.url));
const projectSpec = JSON.parse(
  readFileSync(new URL('../src/config/openapi.json', import.meta.url), 'utf8'),
);

function evaluate(mutate = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'mysql-redocly-parity-'));
  const spec = structuredClone(projectSpec);
  try {
    mutate(spec, root);
    const specFile = join(root, 'openapi.json');
    writeFileSync(specFile, JSON.stringify(spec));
    const result = spawnSync(
      process.execPath,
      [cli, 'lint', '--config', config, '--format', 'json', specFile],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env, REDOCLY_TELEMETRY: 'off', REDOCLY_SUPPRESS_UPDATE_NOTICE: 'true' },
      },
    );
    assert.ifError(result.error);
    assert.ok(result.stdout, result.stderr);
    const { problems } = JSON.parse(result.stdout);
    const errors = problems.filter(({ severity }) => severity === 'error');
    assert.equal(result.status === 0, errors.length === 0, result.stderr);
    return { local: inspectApiPreflight(spec), rules: errors.map(({ ruleId }) => ruleId) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const health = (spec) => spec.paths['/health'].get;
const login = (spec) => spec.paths['/api/v1/users/login'].post;
const getUser = (spec) => spec.paths['/api/v1/users/id/{id}'].get;

test('OpenAPI preflight and Redocly accept the contract', () => {
  assert.deepEqual(evaluate(), { local: [], rules: [] });
});

const checks = [
  [
    'missing operation ID',
    (spec) => delete health(spec).operationId,
    null,
    'operation-operationId',
  ],
  [
    'blank operation ID',
    (spec) => {
      health(spec).operationId = ' ';
    },
    null,
    'rule/operation-id-nonblank',
  ],
  [
    'duplicate operation ID',
    (spec) => {
      health(spec).operationId = spec.paths['/live'].get.operationId;
    },
    null,
    'operation-operationId-unique',
  ],
  [
    'empty operation summary',
    (spec) => {
      health(spec).summary = ' ';
    },
    null,
    'rule/operation-summary',
  ],
  [
    'empty operation tags',
    (spec) => {
      health(spec).tags = [];
    },
    null,
    'rule/operation-tags',
  ],
  [
    'implicit security',
    (spec) => delete health(spec).security,
    null,
    'rule/operation-explicit-security',
  ],
  [
    'missing success response',
    (spec) => delete health(spec).responses['200'],
    null,
    'operation-2xx-response',
  ],
  [
    'missing replacement for a deprecated operation',
    (spec) => {
      health(spec).deprecated = true;
    },
    null,
    'rule/deprecated-operation-replacement',
  ],
  [
    'unresolved reference',
    (spec) => {
      health(spec).responses['200'].content['application/json'].schema = { $ref: '#/missing' };
    },
    /Unresolved reference/,
    'no-unresolved-refs',
  ],
  [
    'missing required path parameter',
    (spec) => {
      getUser(spec).parameters = [];
    },
    null,
    'path-parameters-defined',
  ],
  [
    'unused parameter declared through a local reference',
    (spec) => {
      spec.components.parameters = {
        Other: { in: 'path', name: 'other', required: true, schema: { type: 'string' } },
      };
      getUser(spec).parameters.push({ $ref: '#/components/parameters/Other' });
    },
    null,
    'path-parameters-defined',
  ],
  [
    'referenced path parameter declared optional',
    (spec) => {
      spec.components.parameters = {
        Id: { ...getUser(spec).parameters[0], required: false },
      };
      getUser(spec).parameters = [{ $ref: '#/components/parameters/Id' }];
    },
    null,
    'rule/path-parameter-required',
  ],
  [
    'path parameter without an explicit required flag',
    (spec) => delete getUser(spec).parameters[0].required,
    null,
    'rule/path-parameter-required',
  ],
  [
    'request body without a content map',
    (spec) => {
      login(spec).requestBody = {};
    },
    null,
    'struct',
  ],
  [
    'null operation object',
    (spec) => {
      spec.paths['/health'].get = null;
    },
    null,
    'struct',
  ],
  [
    'JSON request body without a schema',
    (spec) => delete login(spec).requestBody.content['application/json'].schema,
    null,
    'rule/json-request-schema',
  ],
  [
    'referenced JSON request body without a schema',
    (spec) => {
      spec.components.requestBodies = { LoginFixture: { content: { 'application/json': {} } } };
      login(spec).requestBody = { $ref: '#/components/requestBodies/LoginFixture' };
    },
    null,
    'rule/json-request-schema',
  ],
  [
    'chained request body reference without a JSON schema',
    (spec) => {
      spec.components.requestBodies = {
        Alias: { $ref: '#/components/requestBodies/Target' },
        Target: { content: { 'application/json': {} } },
      };
      login(spec).requestBody = { $ref: '#/components/requestBodies/Alias' };
    },
    null,
    'rule/json-request-schema',
  ],
  [
    'blank replacement for a deprecated operation',
    (spec) => {
      health(spec).deprecated = true;
      health(spec)['x-replacement'] = ' ';
    },
    null,
    'rule/deprecated-operation-replacement',
  ],
];
for (const [name, mutate, message, rule] of checks) {
  test(`Redocly rejects: ${name}`, () => {
    const { local, rules } = evaluate(mutate);
    if (message) {
      assert.match(local.join('\n'), message);
    } else {
      assert.deepEqual(local, []);
    }
    assert.ok(rules.includes(rule), `Expected ${rule}; got ${rules.join(', ')}`);
  });
}

test('a deprecated operation with a replacement and public security is allowed', () => {
  const result = evaluate((spec) => {
    health(spec).deprecated = true;
    health(spec)['x-replacement'] = 'Use GET /live for process liveness.';
  });
  assert.deepEqual(result, { local: [], rules: [] });
});

test('non-deprecated operations and non-JSON bodies are not subject to the new rules', () => {
  const result = evaluate((spec) => {
    health(spec).deprecated = false;
    login(spec).requestBody.content = { 'text/plain': {} };
  });
  assert.deepEqual(result, { local: [], rules: [] });
});

test('a path-level required parameter and an optional query parameter are allowed', () => {
  const result = evaluate((spec) => {
    spec.paths['/api/v1/users/id/{id}'].parameters = getUser(spec).parameters;
    getUser(spec).parameters = [
      { in: 'query', name: 'view', required: false, schema: { type: 'string' } },
    ];
  });
  assert.deepEqual(result, { local: [], rules: [] });
});

test('Redocly requires 401 for an explicitly protected operation', () => {
  const { local, rules } = evaluate((spec) => delete getUser(spec).responses['401']);
  assert.deepEqual(local, []);
  assert.ok(rules.includes('project/protected-operation-401'), rules.join(', '));
});

test('Redocly checks inherited protection even without an explicit operation policy', () => {
  const { local, rules } = evaluate((spec) => {
    delete health(spec).security;
  });
  assert.deepEqual(local, []);
  assert.ok(rules.includes('rule/operation-explicit-security'), rules.join(', '));
  assert.ok(rules.includes('project/protected-operation-401'), rules.join(', '));
});

test('an explicit public override or anonymous alternative does not require 401', () => {
  const noSecurity = evaluate((spec) => {
    getUser(spec).security = [];
    delete getUser(spec).responses['401'];
  });
  assert.deepEqual(noSecurity, { local: [], rules: [] });

  const anonymous = evaluate((spec) => {
    getUser(spec).security = [{ bearerAuth: [] }, {}];
    delete getUser(spec).responses['401'];
  });
  assert.deepEqual(anonymous, { local: [], rules: [] });
});

test('both linters reject a resolvable reference to another file', () => {
  const { local, rules } = evaluate((spec, root) => {
    writeFileSync(join(root, 'schema.json'), '{"type":"object"}');
    health(spec).responses['200'].content['application/json'].schema = { $ref: './schema.json' };
  });
  assert.match(local.join('\n'), /External reference not supported/);
  assert.ok(rules.includes('project/document-local-refs'), rules.join(', '));
  assert.ok(!rules.includes('no-unresolved-refs'), rules.join(', '));
});

test('the npm lint pipeline stops before launching Redocly on an external reference', () => {
  const root = mkdtempSync(join(tmpdir(), 'mysql-openapi-preflight-'));
  try {
    for (const path of ['scripts/api', 'scripts/utils', 'src/config', 'tools/node_modules/.bin']) {
      mkdirSync(join(root, path), { recursive: true });
    }
    for (const path of [
      'package.json',
      'scripts/api/api-preflight.ts',
      'scripts/utils/sort.utils.ts',
    ]) {
      copyFileSync(new URL(`../${path}`, import.meta.url), join(root, path));
    }

    const doc = structuredClone(projectSpec);
    health(doc).responses['200'].content['application/json'].schema = { $ref: './schema.json' };
    writeFileSync(join(root, 'src/config/openapi.json'), JSON.stringify(doc));
    writeFileSync(join(root, 'src/config/schema.json'), '{"type":"object"}');

    const marker = 'REDOCLY_WAS_LAUNCHED';
    writeFileSync(join(root, 'tools/node_modules/.bin/redocly'), `#!/bin/sh\necho ${marker}\n`, {
      mode: 0o755,
    });
    const result = spawnSync('npm', ['run', 'api:lint'], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15_000,
    });

    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /External reference not supported by local gate/);
    assert.ok(!result.stdout.includes(marker));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
