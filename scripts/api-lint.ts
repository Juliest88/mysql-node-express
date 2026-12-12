import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OPENAPI_FILE = new URL('../src/config/openapi.json', import.meta.url);

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace']);

const WRITE_METHODS = new Set(['post', 'put', 'patch']);

const SUCCESS_RESPONSE = /^2(?:\d{2}|XX)$/;
const OPENAPI_VERSION = /^3\.\d+\.\d+$/;
const PATH_PARAMETER = /\{([^}]+)\}/g;

type JsonRecord = Record<string, unknown>;

interface OpenApiReferenceObject extends JsonRecord {
  $ref: unknown;
}

interface OpenApiParameterObject extends JsonRecord {
  name?: unknown;
  in?: unknown;
  required?: unknown;
}

interface OpenApiMediaTypeObject extends JsonRecord {
  schema?: unknown;
}

interface OpenApiRequestBodyObject extends JsonRecord {
  content?: Record<string, OpenApiMediaTypeObject>;
}

interface OpenApiOperationObject extends JsonRecord {
  operationId?: unknown;
  summary?: unknown;
  tags?: unknown;
  security?: unknown;
  responses?: Record<string, unknown>;
  deprecated?: unknown;
  'x-replacement'?: unknown;
  requestBody?: unknown;
  parameters?: unknown;
}

interface OpenApiPathItemObject extends JsonRecord {
  parameters?: unknown;
}

interface OpenApiInfoObject extends JsonRecord {
  title?: unknown;
  version?: unknown;
}

interface OpenApiSpecObject extends JsonRecord {
  openapi?: unknown;
  info?: OpenApiInfoObject;
  paths?: Record<string, unknown>;
}

interface ReferenceChainResult {
  value: unknown;
  cycle: string[] | undefined;
}

interface OperationContext {
  spec: OpenApiSpecObject;
  path: string;
  pathItem: OpenApiPathItemObject;
  method: string;
  operation: unknown;
  name: string;
  operationIds: Set<string>;
}

interface PathItemContext {
  spec: OpenApiSpecObject;
  path: string;
  pathItem: unknown;
  operationIds: Set<string>;
}

type OperationRule = (context: OperationContext) => string[];
type DocumentRule = (spec: OpenApiSpecObject) => string[];

const isObject = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isReferenceObject = (value: unknown): value is OpenApiReferenceObject =>
  isObject(value) && Object.hasOwn(value, '$ref');

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const asArray = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);

const issueIf = (condition: unknown, message: string): string[] => (condition ? [message] : []);

/**
 * Resolve a local JSON Pointer.
 */
function resolveReference(spec: unknown, reference: string): unknown {
  if (!reference.startsWith('#')) return undefined;

  try {
    const pointer = decodeURIComponent(reference.slice(1));

    if (pointer === '') return spec;
    if (!pointer.startsWith('/')) return undefined;

    return pointer
      .slice(1)
      .split('/')
      .map((token) => token.replaceAll('~1', '/').replaceAll('~0', '~'))
      .reduce<unknown>(
        (node, key) =>
          node !== null && typeof node === 'object' && Object.hasOwn(node, key)
            ? (node as JsonRecord)[key]
            : undefined,
        spec,
      );
  } catch {
    return undefined;
  }
}

function resolveReferenceChain(spec: unknown, value: unknown): ReferenceChainResult {
  const positions = new Map<string, number>();
  const chain: string[] = [];
  let current: unknown = value;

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
function validateMetadata(spec: OpenApiSpecObject): string[] {
  const openapiVersion = typeof spec.openapi === 'string' ? spec.openapi : '';
  const info = isObject(spec.info) ? (spec.info as OpenApiInfoObject) : undefined;

  return [
    ...issueIf(!OPENAPI_VERSION.test(openapiVersion), 'Expected OpenAPI 3.x'),
    ...issueIf(
      !isNonEmptyString(info?.title) || !isNonEmptyString(info?.version),
      'Missing API title or version',
    ),
    ...issueIf(!isObject(spec.paths) || Object.keys(spec.paths).length === 0, 'Missing API paths'),
  ];
}

/**
 * Operation rules.
 */
function validateOperationId({ operation, name, operationIds }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;
  const id = op.operationId;

  if (!isNonEmptyString(id) || operationIds.has(id)) {
    return [`${name}: missing or duplicate operationId`];
  }

  operationIds.add(id);

  return [];
}

function validateOperationMetadata({ operation, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;

  return issueIf(
    !isNonEmptyString(op.summary) || asArray(op.tags).length === 0,
    `${name}: missing summary or tags`,
  );
}

function validateSecurityPolicy({ operation, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;

  return issueIf(!Array.isArray(op.security), `${name}: missing explicit security policy`);
}

function requiresAuthentication(security: unknown): boolean {
  return (
    Array.isArray(security) &&
    security.length > 0 &&
    security.every((requirement) => isObject(requirement) && Object.keys(requirement).length > 0)
  );
}

function validateAuthenticationResponse({ operation, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;
  const responses = isObject(op.responses) ? op.responses : undefined;

  return issueIf(
    requiresAuthentication(op.security) && !responses?.['401'],
    `${name}: secured operation must document 401 response`,
  );
}

function validateSuccessResponse({ operation, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;
  const responses = isObject(op.responses) ? op.responses : undefined;
  const hasSuccess = Object.keys(responses ?? {}).some((code) => SUCCESS_RESPONSE.test(code));

  return issueIf(!hasSuccess, `${name}: missing success response`);
}

function validateDeprecationPolicy({ operation, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;

  return issueIf(
    Boolean(op.deprecated) && !isNonEmptyString(op['x-replacement']),
    `${name}: deprecated operation must identify a replacement or removal policy`,
  );
}

function validateRequestBody({ spec, operation, method, name }: OperationContext): string[] {
  if (!isObject(operation)) return [];
  const op = operation as OpenApiOperationObject;

  if (!WRITE_METHODS.has(method) || op.requestBody === undefined) {
    return [];
  }

  const body = resolveReferenceChain(spec, op.requestBody).value;

  if (isReferenceObject(op.requestBody) && body === undefined) {
    return [];
  }

  if (!isObject(body) || !isObject((body as OpenApiRequestBodyObject).content)) {
    return [`${name}: invalid requestBody`];
  }

  const content = (body as OpenApiRequestBodyObject).content as Record<string, unknown>;
  const json = content['application/json'];

  return issueIf(
    json !== undefined &&
      (!isObject(json) || (json as OpenApiMediaTypeObject).schema === undefined),
    `${name}: JSON requestBody must define a schema`,
  );
}

/**
 * Path parameter rules.
 *
 * Operation-level definitions override path-level definitions.
 */
function collectPathParameters({
  spec,
  pathItem,
  operation,
}: OperationContext): Map<string, OpenApiParameterObject> | undefined {
  const op = isObject(operation) ? (operation as OpenApiOperationObject) : undefined;
  const definitions = [...asArray(pathItem.parameters), ...asArray(op?.parameters)];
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

  const entries: Array<[string, OpenApiParameterObject]> = [];
  for (const parameter of resolvedDefinitions) {
    if (!isObject(parameter)) continue;
    const param = parameter as OpenApiParameterObject;
    if (param.in === 'path' && isNonEmptyString(param.name)) {
      entries.push([param.name, param]);
    }
  }

  return new Map(entries);
}

function validatePathParameters(context: OperationContext): string[] {
  const { path, name } = context;

  const tokens = new Set<string>();
  for (const [, token] of path.matchAll(PATH_PARAMETER)) {
    if (token !== undefined) tokens.add(token);
  }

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
const OPERATION_RULES: readonly OperationRule[] = Object.freeze([
  validateOperationId,
  validateOperationMetadata,
  validateSecurityPolicy,
  validateAuthenticationResponse,
  validateSuccessResponse,
  validateDeprecationPolicy,
  validateRequestBody,
  validatePathParameters,
]);

function validateOperation(context: OperationContext): string[] {
  if (!isObject(context.operation)) {
    return [`${context.name}: invalid operation object`];
  }

  return OPERATION_RULES.flatMap((rule) => rule(context));
}

function validatePathItem(context: PathItemContext): string[] {
  const { path, pathItem } = context;

  if (!isObject(pathItem)) {
    return [`${path}: invalid path item`];
  }

  return Object.entries(pathItem)
    .filter(([method]) => HTTP_METHODS.has(method))
    .flatMap(([method, operation]) =>
      validateOperation({
        ...context,
        pathItem: pathItem as OpenApiPathItemObject,
        method,
        operation,
        name: `${method.toUpperCase()} ${path}`,
      }),
    );
}

function validatePaths(spec: OpenApiSpecObject): string[] {
  if (!isObject(spec.paths)) return [];

  const operationIds = new Set<string>();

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
function validateReference(spec: unknown, reference: unknown): string[] {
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
function collectReferences(spec: unknown): unknown[] {
  const seen = new WeakSet<object>();
  const pending: unknown[] = [spec];
  const references: unknown[] = [];

  while (pending.length > 0) {
    const value = pending.pop();

    if (value === null || typeof value !== 'object' || seen.has(value)) {
      continue;
    }

    seen.add(value);

    if (Object.hasOwn(value, '$ref')) {
      references.push((value as JsonRecord).$ref);
    }

    Object.values(value).forEach((child) => {
      pending.push(child);
    });
  }

  return references;
}

function validateReferences(spec: OpenApiSpecObject): string[] {
  return collectReferences(spec).flatMap((reference) => validateReference(spec, reference));
}

/**
 * Document rule registry.
 */
const DOCUMENT_RULES: readonly DocumentRule[] = Object.freeze([
  validateMetadata,
  validatePaths,
  validateReferences,
]);

/**
 * Inspect an OpenAPI document without mutating it or performing I/O.
 */
export function inspectApi(spec: unknown): string[] {
  if (!isObject(spec)) {
    return ['Invalid OpenAPI document: expected an object'];
  }

  const issues = DOCUMENT_RULES.flatMap((rule) => rule(spec as OpenApiSpecObject));

  return [...new Set(issues)];
}

/**
 * CLI presentation.
 */
function printIssues(issues: string[]): void {
  const messages = [
    `OpenAPI validation failed (${issues.length} issues):`,
    ...issues.map((issue) => `  - ${issue}`),
  ];

  console.error(messages.join('\n'));

  process.exitCode = 1;
}

function runCli(): void {
  try {
    const spec: unknown = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'));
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
