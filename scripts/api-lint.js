import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OPENAPI_FILE = new URL('../src/config/openapi.json', import.meta.url);

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);

const WRITE_METHODS = new Set(['post', 'put', 'patch']);

const SUCCESS_RESPONSE = /^2(?:\d{2}|XX)$/;
const OPENAPI_VERSION = /^3\.\d+\.\d+$/;
const PATH_PARAMETER = /\{([^}]+)\}/g;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * Resolve a local JSON Pointer reference.
 */
function resolveReference(spec, reference) {
  if (!reference.startsWith('#')) return undefined;

  try {
    const pointer = decodeURIComponent(reference.slice(1));

    if (pointer === '') return spec;
    if (!pointer.startsWith('/')) return undefined;

    const tokens = pointer
      .slice(1)
      .split('/')
      .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'));

    return tokens.reduce((node, key) => {
      if (node === null || typeof node !== 'object' || !Object.hasOwn(node, key)) {
        return undefined;
      }

      return node[key];
    }, spec);
  } catch {
    return undefined;
  }
}

/**
 * Resolve reference chains without entering circular references.
 */
function dereference(spec, value) {
  const seen = new Set();
  let current = value;

  while (isObject(current) && typeof current.$ref === 'string') {
    if (seen.has(current.$ref)) return undefined;

    seen.add(current.$ref);
    current = resolveReference(spec, current.$ref);
  }

  return current;
}

/**
 * Document-level rules.
 */
function validateMetadata(spec, issues) {
  if (!OPENAPI_VERSION.test(spec.openapi ?? '')) {
    issues.push('Expected OpenAPI 3.x');
  }

  if (!isNonEmptyString(spec.info?.title) || !isNonEmptyString(spec.info?.version)) {
    issues.push('Missing API title or version');
  }

  if (!isObject(spec.paths) || Object.keys(spec.paths).length === 0) {
    issues.push('Missing API paths');
  }
}

/**
 * Operation-level rules.
 */
function validateOperationId({ operation, name, operationIds }, issues) {
  const id = operation.operationId;

  if (!isNonEmptyString(id) || operationIds.has(id)) {
    issues.push(`${name}: missing or duplicate operationId`);
    return;
  }

  operationIds.add(id);
}

function validateOperationMetadata({ operation, name }, issues) {
  if (!isNonEmptyString(operation.summary) || !asArray(operation.tags).length) {
    issues.push(`${name}: missing summary or tags`);
  }
}

function validateSecurityPolicy({ operation, name }, issues) {
  if (!Array.isArray(operation.security)) {
    issues.push(`${name}: missing explicit security policy`);
  }
}

function requiresAuthentication(security) {
  return (
    Array.isArray(security) &&
    security.length > 0 &&
    security.every((requirement) => isObject(requirement) && Object.keys(requirement).length > 0)
  );
}

function validateAuthenticationResponse({ operation, name }, issues) {
  if (requiresAuthentication(operation.security) && !operation.responses?.['401']) {
    issues.push(`${name}: secured operation must document 401 response`);
  }
}

function validateSuccessResponse({ operation, name }, issues) {
  const responses = Object.keys(operation.responses ?? {});
  const hasSuccess = responses.some((code) => SUCCESS_RESPONSE.test(code));

  if (!hasSuccess) {
    issues.push(`${name}: missing success response`);
  }
}

function validateDeprecationPolicy({ operation, name }, issues) {
  if (operation.deprecated && !isNonEmptyString(operation['x-replacement'])) {
    issues.push(`${name}: deprecated operation must identify a replacement or removal policy`);
  }
}

function validateRequestBody({ spec, operation, method, name }, issues) {
  if (!WRITE_METHODS.has(method) || operation.requestBody === undefined) return;

  const body = dereference(spec, operation.requestBody);

  if (!isObject(body) || !isObject(body.content)) {
    issues.push(`${name}: invalid requestBody`);
    return;
  }

  const json = body.content['application/json'];

  if (json !== undefined && (!isObject(json) || json.schema === undefined)) {
    issues.push(`${name}: JSON requestBody must define a schema`);
  }
}

/**
 * Path parameter validation.
 *
 * Operation-level parameters override path-level parameters
 * with the same name and location.
 */
function collectPathParameters(spec, pathItem, operation) {
  const parameters = new Map();

  const definitions = [...asArray(pathItem.parameters), ...asArray(operation.parameters)];

  for (const definition of definitions) {
    const parameter = dereference(spec, definition);

    if (!isObject(parameter) || parameter.in !== 'path') continue;
    if (!isNonEmptyString(parameter.name)) continue;

    parameters.set(parameter.name, parameter);
  }

  return parameters;
}

function validateRequiredPathParameters(tokens, parameters, name, issues) {
  for (const token of tokens) {
    if (parameters.get(token)?.required !== true) {
      issues.push(`${name}: missing required path parameter ${token}`);
    }
  }
}

function validateUnexpectedPathParameters(tokens, parameters, name, issues) {
  for (const parameter of parameters.keys()) {
    if (!tokens.has(parameter)) {
      issues.push(`${name}: declared path parameter "${parameter}" is not present in URL`);
    }
  }
}

function validatePathParameters({ spec, path, pathItem, operation, name }, issues) {
  const tokens = new Set([...path.matchAll(PATH_PARAMETER)].map(([, token]) => token));

  const parameters = collectPathParameters(spec, pathItem, operation);

  validateRequiredPathParameters(tokens, parameters, name, issues);
  validateUnexpectedPathParameters(tokens, parameters, name, issues);
}

/**
 * Rule registry.
 *
 * New operation policies can be registered without
 * modifying the validation engine.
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

function validateOperation(context, issues) {
  for (const rule of OPERATION_RULES) {
    rule(context, issues);
  }
}

function validatePathItem(spec, path, pathItem, operationIds, issues) {
  if (!isObject(pathItem)) {
    issues.push(`${path}: invalid path item`);
    return;
  }

  for (const [method, operation] of Object.entries(pathItem)) {
    if (!HTTP_METHODS.has(method)) continue;

    const name = `${method.toUpperCase()} ${path}`;

    if (!isObject(operation)) {
      issues.push(`${name}: invalid operation object`);
      continue;
    }

    validateOperation(
      {
        spec,
        path,
        pathItem,
        method,
        operation,
        operationIds,
        name,
      },
      issues,
    );
  }
}

function validatePaths(spec, issues) {
  if (!isObject(spec.paths)) return;

  const operationIds = new Set();

  for (const [path, item] of Object.entries(spec.paths)) {
    const pathItem = dereference(spec, item);

    validatePathItem(spec, path, pathItem, operationIds, issues);
  }
}

/**
 * Reference validation.
 */
function validateReference(spec, reference, issues) {
  if (typeof reference !== 'string') {
    issues.push('Invalid $ref: expected a string');
    return;
  }

  if (!reference.startsWith('#')) {
    issues.push(`External reference not supported by local gate: ${reference}`);
    return;
  }

  if (resolveReference(spec, reference) === undefined) {
    issues.push(`Unresolved reference: ${reference}`);
  }
}

function validateReferences(spec, issues) {
  const seen = new WeakSet();
  const pending = [spec];

  while (pending.length > 0) {
    const value = pending.pop();

    if (value === null || typeof value !== 'object' || seen.has(value)) {
      continue;
    }

    seen.add(value);

    if (Object.hasOwn(value, '$ref')) {
      validateReference(spec, value.$ref, issues);
    }

    for (const child of Object.values(value)) {
      pending.push(child);
    }
  }
}

const DOCUMENT_RULES = Object.freeze([validateMetadata, validatePaths, validateReferences]);

/**
 * Inspect the OpenAPI document against project policies.
 *
 * Does not mutate the input document or perform I/O.
 */
export function inspectApi(spec) {
  if (!isObject(spec)) {
    return ['Invalid OpenAPI document: expected an object'];
  }

  const issues = [];

  for (const rule of DOCUMENT_RULES) {
    rule(spec, issues);
  }

  return [...new Set(issues)];
}

/**
 * CLI entry point.
 */
function runCli() {
  try {
    const spec = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const issues = inspectApi(spec);

    if (issues.length > 0) {
      console.error(`OpenAPI validation failed (${issues.length} issues):`);

      for (const issue of issues) {
        console.error(`  - ${issue}`);
      }

      process.exitCode = 1;
      return;
    }

    console.log('OpenAPI project contract checks passed.');
  } catch (error) {
    console.error(`OpenAPI validation error: ${error.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
