import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OPENAPI_FILE = new URL('../src/config/openapi.json', import.meta.url);

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);

const WRITE_METHODS = new Set(['post', 'put', 'patch']);

const SUCCESS_RESPONSE = /^2(?:\d{2}|XX)$/;
const OPENAPI_VERSION = /^3\.\d+\.\d+$/;
const PATH_PARAMETER = /\{([^}]+)\}/g;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const isReferenceObject = (value) => isObject(value) && Object.hasOwn(value, '$ref');

const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

const asArray = (value) => (Array.isArray(value) ? value : []);

const issueIf = (condition, message) => (condition ? [message] : []);

/**
 * Resolve a local JSON Pointer.
 */

function resolveReference(spec, reference) {
  if (!reference.startsWith('#')) return undefined;

  try {
    const pointer = decodeURIComponent(reference.slice(1));

    if (pointer === '') return spec;
    if (!pointer.startsWith('/')) return undefined;

    return pointer
      .slice(1)
      .split('/')
      .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce(
        (node, key) =>
          node !== null && typeof node === 'object' && Object.hasOwn(node, key)
            ? node[key]
            : undefined,
        spec,
      );
  } catch {
    return undefined;
  }
}

function resolveReferenceChain(spec, value) {
  const positions = new Map();
  const chain: string[] = [];
  let current = value;

  while (isObject(current) && typeof current.$ref === 'string') {
    const reference = current.$ref;

    if (positions.has(reference)) {
      return {
        value: undefined,
        cycle: chain.slice(positions.get(reference)),
      };
    }

    positions.set(reference, chain.length);
    chain.push(reference);
    current = resolveReference(spec, reference);
  }

  return { value: current, cycle: undefined };
}

/**
 * Document metadata.
 */

function validateMetadata(spec) {
  return [
    ...issueIf(!OPENAPI_VERSION.test(spec.openapi ?? ''), 'Expected OpenAPI 3.x'),

    ...issueIf(
      !isNonEmptyString(spec.info?.title) || !isNonEmptyString(spec.info?.version),
      'Missing API title or version',
    ),

    ...issueIf(!isObject(spec.paths) || Object.keys(spec.paths).length === 0, 'Missing API paths'),
  ];
}

/**
 * Operation rules.
 */

function validateOperationId({ operation, name, operationIds }) {
  const id = operation.operationId;

  if (!isNonEmptyString(id) || operationIds.has(id)) {
    return [`${name}: missing or duplicate operationId`];
  }

  operationIds.add(id);

  return [];
}

function validateOperationMetadata({ operation, name }) {
  return issueIf(
    !isNonEmptyString(operation.summary) || asArray(operation.tags).length === 0,
    `${name}: missing summary or tags`,
  );
}

function validateSecurityPolicy({ operation, name }) {
  return issueIf(!Array.isArray(operation.security), `${name}: missing explicit security policy`);
}

function requiresAuthentication(security) {
  return (
    Array.isArray(security) &&
    security.length > 0 &&
    security.every((requirement) => isObject(requirement) && Object.keys(requirement).length > 0)
  );
}

function validateAuthenticationResponse({ operation, name }) {
  return issueIf(
    requiresAuthentication(operation.security) && !operation.responses?.['401'],
    `${name}: secured operation must document 401 response`,
  );
}

function validateSuccessResponse({ operation, name }) {
  const hasSuccess = Object.keys(operation.responses ?? {}).some((code) =>
    SUCCESS_RESPONSE.test(code),
  );

  return issueIf(!hasSuccess, `${name}: missing success response`);
}

function validateDeprecationPolicy({ operation, name }) {
  return issueIf(
    operation.deprecated && !isNonEmptyString(operation['x-replacement']),
    `${name}: deprecated operation must identify a replacement or removal policy`,
  );
}

function validateRequestBody({ spec, operation, method, name }) {
  if (!WRITE_METHODS.has(method) || operation.requestBody === undefined) {
    return [];
  }

  const body = resolveReferenceChain(spec, operation.requestBody).value;

  if (isReferenceObject(operation.requestBody) && body === undefined) {
    return [];
  }

  if (!isObject(body) || !isObject(body.content)) {
    return [`${name}: invalid requestBody`];
  }

  const json = body.content['application/json'];

  return issueIf(
    json !== undefined && (!isObject(json) || json.schema === undefined),
    `${name}: JSON requestBody must define a schema`,
  );
}

/**
 * Path parameter rules.
 *
 * Operation-level definitions override path-level definitions.
 */

function collectPathParameters({ spec, pathItem, operation }) {
  const definitions = [...asArray(pathItem.parameters), ...asArray(operation.parameters)];
  const resolvedDefinitions = definitions.map(
    (definition) => resolveReferenceChain(spec, definition).value,
  );

  if (
    definitions.some(
      (definition, index) =>
        isReferenceObject(definition) && resolvedDefinitions[index] === undefined,
    )
  ) {
    return undefined;
  }

  return new Map(
    resolvedDefinitions
      .filter(
        (parameter) =>
          isObject(parameter) && parameter.in === 'path' && isNonEmptyString(parameter.name),
      )
      .map((parameter) => [parameter.name, parameter]),
  );
}

function validatePathParameters(context) {
  const { path, name } = context;

  const tokens = new Set([...path.matchAll(PATH_PARAMETER)].map(([, token]) => token));

  const parameters = collectPathParameters(context);

  if (parameters === undefined) {
    return [];
  }

  const missing = [...tokens]
    .filter((token) => parameters.get(token)?.required !== true)
    .map((token) => `${name}: missing required path parameter ${token}`);

  const unexpected = [...parameters.keys()]
    .filter((parameter) => !tokens.has(parameter))
    .map((parameter) => `${name}: declared path parameter "${parameter}" is not present in URL`);

  return [...missing, ...unexpected];
}

/**
 * Operation rule registry.
 */

const OPERATION_RULES = Object.freeze([
  validateOperationId,
  validateOperationMetadata,
  validateSecurityPolicy,
  validateAuthenticationResponse,
  validateSuccessResponse,
  validateDeprecationPolicy,
  validateRequestBody,
  validatePathParameters,
]);

function validateOperation(context) {
  if (!isObject(context.operation)) {
    return [`${context.name}: invalid operation object`];
  }

  return OPERATION_RULES.flatMap((rule) => rule(context));
}

function validatePathItem(context) {
  const { path, pathItem } = context;

  if (!isObject(pathItem)) {
    return [`${path}: invalid path item`];
  }

  return Object.entries(pathItem)
    .filter(([method]) => HTTP_METHODS.has(method))
    .flatMap(([method, operation]) =>
      validateOperation({
        ...context,
        method,
        operation,
        name: `${method.toUpperCase()} ${path}`,
      }),
    );
}

function validatePaths(spec) {
  if (!isObject(spec.paths)) return [];

  const operationIds = new Set();

  return Object.entries(spec.paths).flatMap(([path, item]) => {
    const pathItem = resolveReferenceChain(spec, item).value;

    if (isReferenceObject(item) && pathItem === undefined) {
      return [];
    }

    return validatePathItem({
      spec,
      path,
      pathItem,
      operationIds,
    });
  });
}

/**
 * Reference validation.
 */

function validateReference(spec, reference) {
  if (typeof reference !== 'string') {
    return ['Invalid $ref: expected a string'];
  }

  if (!reference.startsWith('#')) {
    return [`External reference not supported by local gate: ${reference}`];
  }

  if (resolveReference(spec, reference) === undefined) {
    return [`Unresolved reference: ${reference}`];
  }

  const resolution = resolveReferenceChain(spec, { $ref: reference });

  if (resolution.cycle) {
    const references = [...new Set(resolution.cycle)].sort();
    return [`Circular reference chain: ${references.join(', ')}`];
  }

  return [];
}

/**
 * Iterative traversal avoids recursive stack overflow.
 */

function collectReferences(spec) {
  const seen = new WeakSet();
  const pending = [spec];
  const references: unknown[] = [];

  while (pending.length > 0) {
    const value = pending.pop();

    if (value === null || typeof value !== 'object' || seen.has(value)) {
      continue;
    }

    seen.add(value);

    if (Object.hasOwn(value, '$ref')) {
      references.push(value.$ref);
    }

    Object.values(value).forEach((child) => {
      pending.push(child);
    });
  }

  return references;
}

function validateReferences(spec) {
  return collectReferences(spec).flatMap((reference) => validateReference(spec, reference));
}

/**
 * Document rule registry.
 */

const DOCUMENT_RULES = Object.freeze([validateMetadata, validatePaths, validateReferences]);

/**
 * Inspect an OpenAPI document without mutating it or performing I/O.
 */

export function inspectApi(spec) {
  if (!isObject(spec)) {
    return ['Invalid OpenAPI document: expected an object'];
  }

  const issues = DOCUMENT_RULES.flatMap((rule) => rule(spec));

  return [...new Set(issues)];
}

/**
 * CLI presentation.
 */

function printIssues(issues) {
  const messages = [
    `OpenAPI validation failed (${issues.length} issues):`,
    ...issues.map((issue) => `  - ${issue}`),
  ];

  console.error(messages.join('\n'));

  process.exitCode = 1;
}

function runCli() {
  try {
    const spec = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const issues = inspectApi(spec);

    if (issues.length > 0) {
      printIssues(issues);
      return;
    }

    console.log('OpenAPI project contract checks passed.');
  } catch (error) {
    console.error(
      `OpenAPI validation error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
