import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { compareLexical } from '../utils/sort.utils.ts';

const OPENAPI_FILE = new URL('../../src/config/openapi.json', import.meta.url);

const OPENAPI_VERSION = /^3\.\d+\.\d+$/;

type JsonRecord = Record<string, unknown>;

const isObject = (value: unknown): value is JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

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

function findReferenceCycle(spec: unknown, reference: string): string[] | undefined {
  const positions = new Map<string, number>();
  const chain: string[] = [];
  let current = reference;

  while (true) {
    const position = positions.get(current);
    if (position !== undefined) return chain.slice(position);
    positions.set(current, chain.length);
    chain.push(current);

    const target = resolveReference(spec, current);
    if (!isObject(target) || typeof target.$ref !== 'string') return undefined;
    current = target.$ref;
  }
}

/**
 * Document metadata.
 */
function validateMetadata(spec: JsonRecord): string[] {
  const openapiVersion = typeof spec.openapi === 'string' ? spec.openapi : '';
  const info = isObject(spec.info) ? spec.info : undefined;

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
 * Reference validation.
 */
function validateReference(spec: unknown, reference: unknown): string[] {
  if (typeof reference !== 'string') {
    return ['Invalid $ref: expected a string'];
  }

  if (!reference.startsWith('#')) {
    return ['External reference not supported by local gate'];
  }

  if (resolveReference(spec, reference) === undefined) {
    return [`Unresolved reference: ${reference}`];
  }

  const cycle = findReferenceCycle(spec, reference);
  if (cycle) {
    // Canonicalize reference cycles independently of the host locale.
    const references = [...cycle].sort(compareLexical);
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

/**
 * Validate local policies without resolving anything outside the parsed document.
 */
export function inspectApiPreflight(spec: unknown): string[] {
  if (!isObject(spec)) {
    return ['Invalid OpenAPI document: expected an object'];
  }

  const issues = [
    ...validateMetadata(spec),
    ...collectReferences(spec).flatMap((reference) => validateReference(spec, reference)),
  ];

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
    const issues = inspectApiPreflight(spec);

    if (issues.length > 0) {
      printIssues(issues);
      return;
    }

    console.log('OpenAPI local preflight checks passed.');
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
