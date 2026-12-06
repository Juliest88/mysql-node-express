import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const HTTP_METHODS = new Set(['get', 'post', 'patch', 'put', 'delete', 'options', 'head', 'trace']);

function validateMetadata(spec, issues) {
  if (!/^3\./.test(spec.openapi ?? '')) {
    issues.push('Expected OpenAPI 3.x');
  }

  if (!spec.info?.title || !spec.info?.version) {
    issues.push('Missing API title or version');
  }

  if (!Object.keys(spec.paths ?? {}).length) {
    issues.push('Missing API paths');
  }
}

function validateOperationId(operation, name, operationIds, issues) {
  const id = operation.operationId;

  if (!id || operationIds.has(id)) {
    issues.push(`${name}: missing or duplicate operationId`);
  }

  operationIds.add(id);
}

function validatePathParameters(path, item, operation, name, issues) {
  const parameters = [...(item.parameters ?? []), ...(operation.parameters ?? [])];

  for (const [, parameter] of path.matchAll(/\{([^}]+)\}/g)) {
    const exists = parameters.some(
      (p) => p.in === 'path' && p.name === parameter && p.required === true,
    );

    if (!exists) {
      issues.push(`${name}: missing required path parameter ${parameter}`);
    }
  }
}

function validateOperation(operation, name, issues) {
  if (!operation.summary || !operation.tags?.length) {
    issues.push(`${name}: missing summary or tags`);
  }

  if (!Array.isArray(operation.security)) {
    issues.push(`${name}: missing explicit security policy`);
  }

  const hasSuccessResponse = Object.keys(operation.responses ?? {}).some((code) =>
    /^2\d\d$/.test(code),
  );

  if (!hasSuccessResponse) {
    issues.push(`${name}: missing success response`);
  }

  if (operation.deprecated && !operation['x-replacement']) {
    issues.push(`${name}: deprecated operation must identify a replacement or removal policy`);
  }
}

function validatePaths(spec, issues) {
  const operationIds = new Set();

  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    for (const [method, operation] of Object.entries(item)) {
      if (!HTTP_METHODS.has(method)) continue;

      const name = `${method.toUpperCase()} ${path}`;

      validateOperationId(operation, name, operationIds, issues);
      validateOperation(operation, name, issues);
      validatePathParameters(path, item, operation, name, issues);
    }
  }
}

function resolveReference(spec, reference) {
  return reference
    .slice(2)
    .split('/')
    .reduce((node, key) => node?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], spec);
}

function validateReference(spec, reference, issues) {
  if (!reference.startsWith('#/')) {
    issues.push(`External reference not supported by local gate: ${reference}`);
    return;
  }

  if (resolveReference(spec, reference) === undefined) {
    issues.push(`Unresolved reference: ${reference}`);
  }
}

function validateReferences(spec, issues) {
  function visit(value) {
    if (!value || typeof value !== 'object') return;

    if (typeof value.$ref === 'string') {
      validateReference(spec, value.$ref, issues);
    }

    Object.values(value).forEach(visit);
  }

  visit(spec);
}

export function inspectApi(spec) {
  const issues = [];

  validateMetadata(spec, issues);
  validatePaths(spec, issues);
  validateReferences(spec, issues);

  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const spec = JSON.parse(
    readFileSync(new URL('../src/config/openapi.json', import.meta.url), 'utf8'),
  );

  const issues = inspectApi(spec);

  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('OpenAPI project contract checks passed.');
  }
}
