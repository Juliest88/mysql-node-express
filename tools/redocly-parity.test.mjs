import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { inspectApi } from '../scripts/api-lint.ts';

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
    return { local: inspectApi(spec), rules: errors.map(({ ruleId }) => ruleId) };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const health = (spec) => spec.paths['/health'].get;
const login = (spec) => spec.paths['/api/v1/users/login'].post;
const getUser = (spec) => spec.paths['/api/v1/users/id/{id}'].get;

test('both OpenAPI linters accept the current contract', () => {
  assert.deepEqual(evaluate(), { local: [], rules: [] });
});

const checks = [
  [
    'missing operation ID',
    (spec) => delete health(spec).operationId,
    /operationId/,
    'operation-operationId',
  ],
  [
    'duplicate operation ID',
    (spec) => {
      health(spec).operationId = spec.paths['/live'].get.operationId;
    },
    /operationId/,
    'operation-operationId-unique',
  ],
  [
    'empty operation summary',
    (spec) => {
      health(spec).summary = ' ';
    },
    /summary or tags/,
    'rule/operation-summary',
  ],
  [
    'empty operation tags',
    (spec) => {
      health(spec).tags = [];
    },
    /summary or tags/,
    'rule/operation-tags',
  ],
  [
    'implicit security',
    (spec) => delete health(spec).security,
    /explicit security/,
    'rule/operation-explicit-security',
  ],
  [
    'missing success response',
    (spec) => delete health(spec).responses['200'],
    /success response/,
    'operation-2xx-response',
  ],
  [
    'missing replacement for a deprecated operation',
    (spec) => {
      health(spec).deprecated = true;
    },
    /replacement or removal policy/,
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
    /missing required path parameter/,
    'path-parameters-defined',
  ],
  [
    'JSON request body without a schema',
    (spec) => delete login(spec).requestBody.content['application/json'].schema,
    /JSON requestBody must define a schema/,
    'rule/json-request-schema',
  ],
  [
    'referenced JSON request body without a schema',
    (spec) => {
      spec.components.requestBodies = { LoginFixture: { content: { 'application/json': {} } } };
      login(spec).requestBody = { $ref: '#/components/requestBodies/LoginFixture' };
    },
    /JSON requestBody must define a schema/,
    'rule/json-request-schema',
  ],
  [
    'blank replacement for a deprecated operation',
    (spec) => {
      health(spec).deprecated = true;
      health(spec)['x-replacement'] = ' ';
    },
    /replacement or removal policy/,
    'rule/deprecated-operation-replacement',
  ],
];
for (const [name, mutate, message, rule] of checks) {
  test(`both linters reject: ${name}`, () => {
    const { local, rules } = evaluate(mutate);
    assert.match(local.join('\n'), message);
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

test('both linters require 401 for an explicitly protected operation', () => {
  const { local, rules } = evaluate((spec) => delete getUser(spec).responses['401']);
  assert.match(local.join('\n'), /must document 401/);
  assert.ok(rules.includes('project/protected-operation-401'), rules.join(', '));
});

test('Redocly checks inherited protection even without an explicit operation policy', () => {
  const { local, rules } = evaluate((spec) => {
    delete health(spec).security;
  });
  assert.match(local.join('\n'), /explicit security policy/);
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
