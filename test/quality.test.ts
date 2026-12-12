import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { inspectApi } from '../scripts/api-lint.ts';
import { checkGraph } from '../scripts/architecture.ts';
import { PAGINATION } from '../src/modules/users/constants/pagination.ts';
import { USER_PUBLIC_FIELDS } from '../src/modules/users/models/user.model.ts';
import { MAX_ERROR_DETAILS } from '../src/shared/middleware/error.middleware.ts';

type ApiSpecInput = Parameters<typeof inspectApi>[0];
type DependencyGraph = Parameters<typeof checkGraph>[0];

interface OpenApiSchemaObject {
  type?: string;
  maxItems?: number;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, OpenApiSchemaObject>;
  $ref?: unknown;
}

interface OpenApiOperationObject {
  deprecated?: boolean;
  security?: Array<Record<string, unknown>>;
  parameters?: Array<Record<string, unknown>>;
  requestBody?: {
    required?: boolean;
    $ref?: unknown;
    content?: {
      'application/json'?: {
        schema?: OpenApiSchemaObject;
      };
    };
  };
  responses?: Record<
    string,
    {
      content?: {
        'application/json'?: {
          schema?: OpenApiSchemaObject;
        };
      };
    }
  >;
  $ref?: unknown;
}

interface OpenApiPathItemObject {
  $ref?: unknown;
  [method: string]: OpenApiOperationObject | unknown;
}

interface OpenApiDocument {
  security?: Array<Record<string, unknown>>;
  paths: Record<string, OpenApiPathItemObject>;
  components: {
    schemas: Record<string, OpenApiSchemaObject>;
    pathItems?: Record<string, unknown>;
    requestBodies?: Record<string, unknown>;
    parameters?: Record<string, unknown>;
  };
}

const spec = JSON.parse(
  readFileSync(new URL('../src/config/openapi.json', import.meta.url), 'utf8'),
) as OpenApiDocument;

const cloneSpec = (): OpenApiDocument => structuredClone(spec);

function getOperation(document: OpenApiDocument, path: string, method: string) {
  const operation = document.paths[path]?.[method];
  assert.ok(operation && typeof operation === 'object', `missing ${method.toUpperCase()} ${path}`);
  return operation as OpenApiOperationObject;
}

test('OpenAPI contains explicit operations, security and valid local references', () => {
  assert.deepEqual(inspectApi(spec as unknown as ApiSpecInput), []);
});

test('OpenAPI defaults to Bearer auth with explicit public exceptions', () => {
  assert.deepEqual(spec.security, [{ bearerAuth: [] }]);
  const publicOperations = Object.entries(spec.paths).flatMap(([path, operations]) =>
    Object.entries(operations)
      .filter(
        ([key, value]) =>
          key !== '$ref' && (value as OpenApiOperationObject).security?.length === 0,
      )
      .map(([method]) => `${method.toUpperCase()} ${path}`),
  );
  assert.deepEqual(publicOperations.sort(), [
    'GET /health',
    'GET /live',
    'POST /api/v1/users',
    'POST /api/v1/users/login',
    'POST /api/v1/users/logout',
    'POST /api/v1/users/refresh',
  ]);
  const refresh = getOperation(spec, '/api/v1/users/refresh', 'post');
  assert.equal(refresh.requestBody?.required, true);
  assert.equal(
    refresh.requestBody?.content?.['application/json']?.schema?.$ref,
    '#/components/schemas/RefreshRequest',
  );
});

test('OpenAPI array maxima match runtime limits', () => {
  const getUsers = getOperation(spec, '/api/v1/users', 'get');
  const list = getUsers.responses?.['200']?.content?.['application/json']?.schema;
  assert.equal(list?.maxItems, PAGINATION.maxLimit);
  assert.equal(spec.components.schemas.Error?.properties?.details?.maxItems, MAX_ERROR_DETAILS);
});

test('OpenAPI user and session responses match the public user fields', () => {
  const { User, Session, TokenPair } = spec.components.schemas;
  assert.ok(User && Session && TokenPair);
  const publicFields = [...USER_PUBLIC_FIELDS].sort();

  assert.deepEqual(Object.keys(User.properties ?? {}).sort(), publicFields);
  assert.deepEqual([...(User.required ?? [])].sort(), publicFields);
  assert.deepEqual(Session.properties, {
    ...(User.properties ?? {}),
    ...(TokenPair.properties ?? {}),
  });
  assert.deepEqual(Object.keys(TokenPair.properties ?? {}).sort(), ['refresh_token', 'token']);
  assert.deepEqual(
    [...(Session.required ?? [])].sort(),
    [...publicFields, ...(TokenPair.required ?? [])].sort(),
  );

  for (const schema of [User, Session]) {
    assert.equal(schema.additionalProperties, false);
    assert.equal(Object.hasOwn(schema.properties ?? {}, 'password'), false);
    assert.equal(Object.hasOwn(schema.properties ?? {}, 'auth_version'), false);
  }
});

test('API gate catches broken references and undocumented deprecations', () => {
  const broken = cloneSpec();
  const getHealth = getOperation(broken, '/health', 'get');
  getHealth.deprecated = true;
  const healthSchema = getHealth.responses?.['200']?.content?.['application/json']?.schema;
  assert.ok(healthSchema);
  healthSchema.$ref = '#/missing';

  assert.deepEqual(
    inspectApi(broken as unknown as ApiSpecInput).sort(),
    [
      'GET /health: deprecated operation must identify a replacement or removal policy',
      'Unresolved reference: #/missing',
    ].sort(),
  );
});

test('API gate reports unresolved references without cascading contract errors', () => {
  const broken = cloneSpec();
  broken.paths['/health'] = { $ref: '#/components/pathItems/Missing' };
  const postUsers = getOperation(broken, '/api/v1/users', 'post');
  postUsers.requestBody = {
    $ref: '#/components/requestBodies/Missing',
  };
  const getUserById = getOperation(broken, '/api/v1/users/id/{id}', 'get');
  getUserById.parameters = [{ $ref: '#/components/parameters/Missing' }];

  assert.deepEqual(
    inspectApi(broken as unknown as ApiSpecInput).sort(),
    [
      'Unresolved reference: #/components/parameters/Missing',
      'Unresolved reference: #/components/pathItems/Missing',
      'Unresolved reference: #/components/requestBodies/Missing',
    ].sort(),
  );
});

test('API gate reports circular reference chains without rejecting recursive schemas', () => {
  const circular = cloneSpec();
  circular.paths['/health'] = { $ref: '#/components/pathItems/A' };
  circular.components.pathItems = {
    A: { $ref: '#/components/pathItems/B' },
    B: { $ref: '#/components/pathItems/A' },
  };

  assert.deepEqual(inspectApi(circular as unknown as ApiSpecInput), [
    'Circular reference chain: #/components/pathItems/A, #/components/pathItems/B',
  ]);

  const recursive = cloneSpec();
  recursive.components.schemas.Node = {
    type: 'object',
    properties: {
      child: { $ref: '#/components/schemas/Node' },
    },
  };

  assert.deepEqual(inspectApi(recursive as unknown as ApiSpecInput), []);
});

test('API gate reports malformed references directly', () => {
  const malformed = cloneSpec();
  const getHealth = getOperation(malformed, '/health', 'get');
  const healthSchema = getHealth.responses?.['200']?.content?.['application/json']?.schema;
  assert.ok(healthSchema);
  healthSchema.$ref = 42;

  assert.deepEqual(inspectApi(malformed as unknown as ApiSpecInput), [
    'Invalid $ref: expected a string',
  ]);
});

test('architecture gate catches forbidden dependencies and cycles', () => {
  const graph = new Map([
    ['models/user.ts', ['controllers/user.ts']],
    ['controllers/user.ts', ['models/user.ts']],
  ]) as unknown as DependencyGraph;
  const issues = checkGraph(graph);

  assert.ok(issues.some((issue) => issue.startsWith('Forbidden dependency')));
  assert.ok(issues.some((issue) => issue.startsWith('Circular dependency')));
});
