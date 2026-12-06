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
  assert.equal(inspectApi(broken).length, 2);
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
