import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(new URL('../../tools/package.json', import.meta.url));

const SOURCE_ROOT = new URL('../../src/', import.meta.url);

const SOURCE_EXTENSIONS = Object.freeze(['.ts']);

type Rules = Readonly<Record<string, readonly string[]>>;
type DependencyGraph = Map<string, string[]>;

interface TsModuleShape {
  default?: TsApi;
}

interface TsExpressionNode {
  kind: number;
  text?: string;
}

interface TsCallExpressionNode {
  expression: TsExpressionNode;
  arguments: readonly TsExpressionNode[];
  getStart(sourceFile?: unknown): number;
}

interface TsImportClauseNode {
  isTypeOnly?: boolean;
}

interface TsImportOrExportNode {
  importClause?: TsImportClauseNode;
  isTypeOnly?: boolean;
  moduleSpecifier?: TsExpressionNode;
}

interface TsImportTypeNode {
  argument: { literal?: unknown };
}

interface TsSourceFile {
  getLineAndCharacterOfPosition(position: number): { line: number; character: number };
}

interface TsApi {
  SyntaxKind: {
    ImportKeyword: number;
  };
  ScriptTarget: {
    Latest: number;
  };
  ScriptKind: {
    TS: number;
  };
  createSourceFile(
    fileName: string,
    sourceText: string,
    languageVersion: number,
    setParentNodes: boolean,
    scriptKind: number,
  ): TsSourceFile;
  isStringLiteral(node: unknown): node is { text: string };
  isNoSubstitutionTemplateLiteral(node: unknown): node is { text: string };
  isCallExpression(node: unknown): node is TsCallExpressionNode;
  isIdentifier(node: unknown): node is { text: string };
  isImportDeclaration(node: unknown): node is TsImportOrExportNode;
  isExportDeclaration(node: unknown): node is TsImportOrExportNode;
  isImportTypeNode(node: unknown): node is TsImportTypeNode;
  forEachChild(node: unknown, cbNode: (child: unknown) => void): void;
}

interface TraversalFrame {
  file: string;
  dependencies: Iterator<string, undefined>;
}

interface CollectedImports {
  imports: string[];
  typeImports: string[];
  issues: string[];
}

interface GraphReadResult {
  graph: DependencyGraph;
  typeGraph: DependencyGraph;
  issues: string[];
}

function freezePolicies(policies: Rules): Rules {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(policies).map(([key, values]) => [key, Object.freeze([...values])]),
    ),
  );
}

const LAYER_POLICIES: Rules = freezePolicies({
  'server.ts': ['bootstrap', 'config', 'db', 'infrastructure', 'utils'],
  bootstrap: ['app.ts', 'composition.ts', 'infrastructure', 'repositories', 'services', 'utils'],

  'app.types.ts': [],
  'composition.ts': ['services', 'middleware'],
  'app.ts': ['http', 'docs', 'middleware', 'constants', 'utils'],
  http: ['controllers', 'routes', 'middleware', 'constants', 'utils'],

  models: ['constants'],
  errors: [],
  ports: [],
  constants: [],
  dtos: ['models', 'constants'],
  repositories: ['models', 'constants', 'utils', 'errors'],
  services: ['models', 'dtos', 'constants', 'utils'],
  controllers: ['dtos', 'constants', 'config', 'utils'],
  routes: ['middleware', 'constants'],
  middleware: ['models', 'dtos', 'constants', 'config', 'utils', 'errors'],
  db: ['config', 'utils', 'errors'],
  infrastructure: ['config', 'utils', 'constants'],
  docs: ['config'],
  config: ['constants'],
  utils: ['constants', 'errors'],
});

// Explicit contracts that may cross a boundary in the type system, never at runtime.
const CROSS_LAYER_TYPES: Readonly<Record<string, readonly string[]>> = {
  bootstrap: ['shared/db/index.ts'],
  'app.ts': ['app.types.ts'],
  http: ['app.types.ts'],
  'app.types.ts': [
    'modules/auth/middleware/auth.middleware.types.ts',
    'shared/middleware/observability/observability.types.ts',
    'shared/middleware/rate-limit/rate-limit.ports.ts',
    'shared/ports/password-hasher.ports.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/users/services/user.ports.ts',
  ],
  'composition.ts': ['app.types.ts'],
  dtos: ['modules/auth/services/auth.types.ts'],
  services: ['shared/ports/auth-metrics.ports.ts', 'shared/ports/password-hasher.ports.ts'],
  controllers: [
    'modules/auth/middleware/auth.middleware.types.ts',
    'modules/users/models/user.types.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'modules/users/services/user.ports.ts',
    'modules/users/services/user.types.ts',
  ],
  routes: [
    'modules/users/controllers/user.controller.types.ts',
    'modules/auth/controllers/auth.controller.ts',
  ],
  middleware: [
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'shared/ports/auth-metrics.ports.ts',
  ],
  infrastructure: [
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'shared/ports/password-hasher.ports.ts',
  ],
  repositories: [
    'shared/db/index.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'modules/auth/services/refresh-token.ports.ts',
    'modules/auth/services/refresh-token.types.ts',
    'modules/users/services/user.ports.ts',
    'modules/users/services/user.types.ts',
  ],
};

const FORBIDDEN_PACKAGES: Rules = freezePolicies({
  constants: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  models: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  dtos: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  services: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  controllers: ['mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken'],
});

function loadTypeScript(): TsApi {
  const loaded = require('typescript') as TsModuleShape & Partial<TsApi>;
  const ts = (loaded.default ?? loaded) as Partial<TsApi>;

  if (typeof ts.createSourceFile !== 'function' || !ts.ScriptTarget || !ts.ScriptKind) {
    throw new Error('Installed TypeScript package does not expose the required Compiler API');
  }

  return ts as TsApi;
}

function layerOf(file: string): string {
  const parts = file.split('/');
  if (parts[0] === 'shared' && parts.length > 2) return parts[1] ?? '';
  if (parts[0] === 'modules' && parts.length > 3) {
    if (parts[1] === 'auth' || parts[1] === 'users') return parts[2] ?? '';
    return 'modules';
  }
  return parts[0] ?? '';
}

function normalizePath(root: string, file: string): string {
  return relative(root, file).split(sep).join('/');
}

function isInsideRoot(root: string, file: string): boolean {
  const path = relative(root, file);

  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function isSourceFile(file: string): boolean {
  return SOURCE_EXTENSIONS.some((extension) => file.endsWith(extension));
}

function packageName(specifier: string): string {
  const parts = specifier.split('/');

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? '');
}

/**
 * Architectural dependency rules.
 */
function validateLayer(file: string, rules: Rules, issues: string[]): boolean {
  const layer = layerOf(file);

  if (!Object.hasOwn(rules, layer)) {
    issues.push(`Unregistered architectural layer: ${file} (${layer})`);
    return false;
  }

  return true;
}

function validateLayerDependencies(
  file: string,
  imports: readonly string[],
  rules: Rules,
  issues: string[],
  crossLayerTypes: Rules,
): void {
  if (!validateLayer(file, rules, issues)) return;

  const sourceLayer = layerOf(file);
  const allowed = rules[sourceLayer] ?? [];

  for (const target of imports) {
    const targetLayer = layerOf(target);

    // The statement builder is the only runtime DB dependency allowed in repositories.
    if (sourceLayer === 'repositories' && target === 'shared/db/sql.ts') continue;
    const migrationModule = /^shared\/db\/migrate(?:\.[a-z-]+)?\.ts$/;
    if (migrationModule.test(target) && !migrationModule.test(file)) {
      issues.push(`Forbidden dependency: ${file} -> ${target}`);
      continue;
    }
    if (
      sourceLayer !== targetLayer &&
      !allowed.includes(targetLayer) &&
      !crossLayerTypes[sourceLayer]?.includes(target)
    ) {
      issues.push(`Forbidden dependency: ${file} -> ${target}`);
    }
  }
}

function validateDependencies(
  graph: ReadonlyMap<string, readonly string[]>,
  rules: Rules,
  issues: string[],
  crossLayerTypes: Rules = {},
): void {
  for (const [file, imports] of graph) {
    validateLayerDependencies(file, imports, rules, issues, crossLayerTypes);
  }
}

/**
 * Iterative depth-first traversal.
 *
 * Detects cycles without recursive stack growth.
 */
function createFrame(graph: ReadonlyMap<string, readonly string[]>, file: string): TraversalFrame {
  return {
    file,
    dependencies: [...(graph.get(file) ?? [])].sort().values(),
  };
}

function reportCycle(
  target: string,
  active: ReadonlyMap<string, number>,
  stack: readonly TraversalFrame[],
  issues: string[],
): void {
  const start = active.get(target);

  const cycle = [...stack.slice(start).map(({ file }) => file), target];

  issues.push(`Circular dependency: ${cycle.join(' -> ')}`);
}

function traverseGraph(
  graph: ReadonlyMap<string, readonly string[]>,
  root: string,
  visited: Set<string>,
  issues: string[],
): void {
  const active = new Map<string, number>([[root, 0]]);
  const stack: TraversalFrame[] = [createFrame(graph, root)];

  while (true) {
    const frame = stack.at(-1);
    if (!frame) break;

    const { done, value: target } = frame.dependencies.next();
    if (done) {
      active.delete(frame.file);
      visited.add(frame.file);
      stack.pop();
      continue;
    }

    if (active.has(target)) {
      reportCycle(target, active, stack, issues);
      continue;
    }

    if (visited.has(target)) continue;

    active.set(target, stack.length);
    stack.push(createFrame(graph, target));
  }
}

function validateCycles(graph: ReadonlyMap<string, readonly string[]>, issues: string[]): void {
  const visited = new Set<string>();

  for (const file of [...graph.keys()].sort()) {
    if (!visited.has(file)) {
      traverseGraph(graph, file, visited, issues);
    }
  }
}

/**
 * Pure architectural graph validation.
 */
export function checkGraph(
  graph: ReadonlyMap<string, readonly string[]>,
  rules: Rules = LAYER_POLICIES,
): string[] {
  const issues: string[] = [];

  validateDependencies(graph, rules, issues);
  validateCycles(graph, issues);

  return [...new Set(issues)].sort();
}

/**
 * AST-based import extraction.
 */
function isLiteralSpecifier(ts: TsApi, node: unknown): node is { text: string } {
  return (
    node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  );
}

function isImportCall(ts: TsApi, node: unknown): node is TsCallExpressionNode {
  return ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
}

function isRequireCall(ts: TsApi, node: unknown): node is TsCallExpressionNode {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require'
  );
}

function readImportSpecifier(ts: TsApi, node: unknown): unknown {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }

  if (isImportCall(ts, node) || isRequireCall(ts, node)) {
    return node.arguments[0];
  }

  return undefined;
}

function isTypeOnlyImport(ts: TsApi, node: unknown): boolean {
  // Under verbatimModuleSyntax, an inline `import { type T }` still loads the module.
  return (
    (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly === true) ||
    (ts.isExportDeclaration(node) && node.isTypeOnly === true) ||
    ts.isImportTypeNode(node)
  );
}

function collectImports(ts: TsApi, source: string, file: string): CollectedImports {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const imports = new Set<string>();
  const typeImports = new Set<string>();
  const issues: string[] = [];
  const pending: unknown[] = [tree];

  while (pending.length > 0) {
    const node = pending.pop();
    const specifier = ts.isImportTypeNode(node)
      ? node.argument.literal
      : readImportSpecifier(ts, node);

    if (isLiteralSpecifier(ts, specifier)) {
      (isTypeOnlyImport(ts, node) ? typeImports : imports).add(specifier.text);
    } else if (isImportCall(ts, node) || isRequireCall(ts, node)) {
      const callNode = node as TsCallExpressionNode;
      const { line } = tree.getLineAndCharacterOfPosition(callNode.getStart(tree));

      issues.push(`Non-literal module import: ${file}:${line + 1}`);
    }

    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }

  return {
    imports: [...imports].sort(),
    typeImports: [...typeImports].sort(),
    issues,
  };
}

/**
 * Module resolution.
 */
function validateExternalImport(file: string, specifier: string, issues: string[]): void {
  const layer = layerOf(file);
  const blocked = FORBIDDEN_PACKAGES[layer] ?? [];

  if (
    blocked.includes(packageName(specifier)) ||
    (packageName(specifier) === 'mysql2' && layer !== 'db')
  ) {
    issues.push(`Forbidden package in ${layer}: ${file} -> ${specifier}`);
  }
}

function resolveLocalImport(
  root: string,
  file: string,
  specifier: string,
  issues: string[],
): string | undefined {
  const source = normalizePath(root, file);
  const candidate = resolve(dirname(file), specifier);

  let target: string;

  try {
    target = realpathSync(candidate);

    if (!statSync(target).isFile()) {
      throw new Error('Expected a file');
    }
  } catch {
    issues.push(`Unresolved import: ${source} -> ${specifier}`);
    return undefined;
  }

  if (!isInsideRoot(root, target)) {
    issues.push(`Source imports outside src: ${source} -> ${specifier}`);
    return undefined;
  }

  return normalizePath(root, target);
}

function resolveImport(
  root: string,
  file: string,
  specifier: string,
  issues: string[],
): string | undefined {
  if (specifier.startsWith('.')) {
    return resolveLocalImport(root, file, specifier, issues);
  }

  if (isAbsolute(specifier) || specifier.startsWith('file:')) {
    issues.push(`Absolute source import: ${normalizePath(root, file)} -> ${specifier}`);

    return undefined;
  }

  validateExternalImport(normalizePath(root, file), specifier, issues);

  return undefined;
}

/**
 * File system adapter.
 */
function discoverFiles(root: string): string[] {
  return readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && isSourceFile(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

function readModule(ts: TsApi, root: string, file: string, issues: string[]) {
  const relativePath = normalizePath(root, file);
  const source = readFileSync(file, 'utf8');
  const result = collectImports(ts, source, relativePath);

  issues.push(...result.issues);

  const resolveAll = (specifiers: readonly string[]) => {
    const targets = specifiers
      .map((specifier) => resolveImport(root, file, specifier, issues))
      .filter((target): target is string => target !== undefined);

    return [...new Set(targets)].sort();
  };

  return {
    dependencies: resolveAll(result.imports),
    typeDependencies: resolveAll(result.typeImports),
  };
}

export function readGraph(root: string): GraphReadResult {
  const ts = loadTypeScript();
  const sourceRoot = realpathSync(resolve(root));

  const graph: DependencyGraph = new Map();
  const typeGraph: DependencyGraph = new Map();
  const issues: string[] = [];

  for (const file of discoverFiles(sourceRoot)) {
    const relativePath = normalizePath(sourceRoot, file);

    const { dependencies, typeDependencies } = readModule(ts, sourceRoot, file, issues);
    graph.set(relativePath, dependencies);
    typeGraph.set(relativePath, typeDependencies);
  }

  return {
    graph,
    typeGraph,
    issues: [...new Set(issues)].sort(),
  };
}

export function checkSourceArchitecture({ graph, typeGraph, issues }: GraphReadResult): string[] {
  const violations = [...issues, ...checkGraph(graph)];

  validateDependencies(typeGraph, LAYER_POLICIES, violations, CROSS_LAYER_TYPES);

  return [...new Set(violations)].sort();
}

/**
 * CLI entry point.
 */
function runCli(): void {
  try {
    const source = readGraph(fileURLToPath(SOURCE_ROOT));
    const violations = checkSourceArchitecture(source);

    if (violations.length > 0) {
      console.error(`Architecture validation failed (${violations.length} issues):`);

      for (const violation of violations) {
        console.error(`  - ${violation}`);
      }

      process.exitCode = 1;
      return;
    }

    console.log(`Architecture checks passed (${source.graph.size} source modules).`);
  } catch (error) {
    console.error(
      `Architecture validation error: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli();
}
