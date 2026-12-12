import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { inspectApi } from '../scripts/api-lint.js';
import { checkGraph } from '../scripts/architecture.js';

const spec = JSON.parse(
  readFileSync(new URL('../src/config/openapi.json', import.meta.url), 'utf8'),
);

test('OpenAPI contains explicit operations, security and valid local references', () => {
  assert.deepEqual(inspectApi(spec), []);
  assert.equal(spec.components.schemas.User.properties.password, undefined);
});

test('API gate catches broken references and undocumented deprecations', () => {
  const broken = structuredClone(spec);
  broken.paths['/health'].get.deprecated = true;
  broken.paths['/health'].get.responses['200'].content['application/json'].schema.$ref =
    '#/missing';

  assert.deepEqual(
    inspectApi(broken).sort(),
    [
      'GET /health: deprecated operation must identify a replacement or removal policy',
      'Unresolved reference: #/missing',
    ].sort(),
  );
});

test('API gate reports unresolved references without cascading contract errors', () => {
  const broken = structuredClone(spec);
  broken.paths['/health'] = { $ref: '#/components/pathItems/Missing' };
  broken.paths['/api/v1/users'].post.requestBody = {
    $ref: '#/components/requestBodies/Missing',
  };
  broken.paths['/api/v1/users/id/{id}'].get.parameters = [
    { $ref: '#/components/parameters/Missing' },
  ];

  assert.deepEqual(
    inspectApi(broken).sort(),
    [
      'Unresolved reference: #/components/parameters/Missing',
      'Unresolved reference: #/components/pathItems/Missing',
      'Unresolved reference: #/components/requestBodies/Missing',
    ].sort(),
  );
});

test('API gate reports circular reference chains without rejecting recursive schemas', () => {
  const circular = structuredClone(spec);
  circular.paths['/health'] = { $ref: '#/components/pathItems/A' };
  circular.components.pathItems = {
    A: { $ref: '#/components/pathItems/B' },
    B: { $ref: '#/components/pathItems/A' },
  };

  assert.deepEqual(inspectApi(circular), [
    'Circular reference chain: #/components/pathItems/A, #/components/pathItems/B',
  ]);

  const recursive = structuredClone(spec);
  recursive.components.schemas.Node = {
    type: 'object',
    properties: {
      child: { $ref: '#/components/schemas/Node' },
    },
  };

  assert.deepEqual(inspectApi(recursive), []);
});

test('API gate reports malformed references directly', () => {
  const malformed = structuredClone(spec);
  malformed.paths['/health'].get.responses['200'].content['application/json'].schema.$ref = 42;

  assert.deepEqual(inspectApi(malformed), ['Invalid $ref: expected a string']);
});

test('architecture gate catches forbidden dependencies and cycles', () => {
  const graph = new Map([
    ['models/user.js', ['controllers/user.js']],
    ['controllers/user.js', ['models/user.js']],
  ]);
  const issues = checkGraph(graph);
  assert.ok(issues.some((issue) => issue.startsWith('Forbidden dependency')));
  assert.ok(issues.some((issue) => issue.startsWith('Circular dependency')));
});
