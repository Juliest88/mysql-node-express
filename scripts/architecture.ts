import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(new URL('../tools/package.json', import.meta.url));

const SOURCE_ROOT = new URL('../src/', import.meta.url);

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
  forEachChild(node: unknown, cbNode: (child: unknown) => void): void;
}

interface TraversalFrame {
  file: string;
  index: number;
  dependencies: string[];
}

interface CollectedImports {
  imports: string[];
  issues: string[];
}

interface GraphReadResult {
  graph: DependencyGraph;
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
  'server.ts': ['app.ts', 'config', 'db', 'infrastructure', 'repositories', 'services', 'utils'],

  'app.types.ts': [],
  'app.ts': [
    'config',
    'controllers',
    'services',
    'routes',
    'middleware',
    'docs',
    'constants',
    'utils',
  ],

  models: ['constants'],
  constants: [],
  dtos: ['models', 'constants'],
  repositories: ['models', 'constants', 'utils'],
  services: ['models', 'dtos', 'constants', 'utils'],
  controllers: ['dtos', 'constants', 'config', 'utils'],
  routes: ['middleware', 'constants'],
  middleware: ['models', 'dtos', 'constants', 'config', 'utils'],
  db: ['config', 'utils'],
  infrastructure: ['config', 'utils'],
  docs: ['config'],
  config: ['constants'],
  utils: ['constants'],
});

const FORBIDDEN_PACKAGES: Rules = freezePolicies({
  constants: ['express', 'mysql2', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  models: ['express', 'mysql2', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  dtos: ['express', 'mysql2', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  services: ['express', 'mysql2', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  controllers: ['mysql2', 'bcryptjs', 'jsonwebtoken'],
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
  return file.split('/')[0];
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

  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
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
): void {
  if (!validateLayer(file, rules, issues)) return;

  const sourceLayer = layerOf(file);
  const allowed = rules[sourceLayer];

  for (const target of imports) {
    const targetLayer = layerOf(target);

    if (sourceLayer !== targetLayer && !allowed.includes(targetLayer)) {
      issues.push(`Forbidden dependency: ${file} -> ${target}`);
    }
  }
}

function validateDependencies(
  graph: ReadonlyMap<string, readonly string[]>,
  rules: Rules,
  issues: string[],
): void {
  for (const [file, imports] of graph) {
    validateLayerDependencies(file, imports, rules, issues);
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
    index: 0,
    dependencies: [...(graph.get(file) ?? [])].sort(),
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

  while (stack.length > 0) {
    const frame = stack[stack.length - 1];

    if (frame.index >= frame.dependencies.length) {
      active.delete(frame.file);
      visited.add(frame.file);
      stack.pop();
      continue;
    }

    const target = frame.dependencies[frame.index++];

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
  if (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly) return undefined;
  if (ts.isExportDeclaration(node) && node.isTypeOnly) return undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return node.moduleSpecifier;
  }

  if (isImportCall(ts, node) || isRequireCall(ts, node)) {
    return node.arguments[0];
  }

  return undefined;
}

function collectImports(ts: TsApi, source: string, file: string): CollectedImports {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const imports = new Set<string>();
  const issues: string[] = [];
  const pending: unknown[] = [tree];

  while (pending.length > 0) {
    const node = pending.pop();
    const specifier = readImportSpecifier(ts, node);

    if (isLiteralSpecifier(ts, specifier)) {
      imports.add(specifier.text);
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
    issues,
  };
}

/**
 * Module resolution.
 */
function validateExternalImport(file: string, specifier: string, issues: string[]): void {
  const layer = layerOf(file);
  const blocked = FORBIDDEN_PACKAGES[layer] ?? [];

  if (blocked.includes(packageName(specifier))) {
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

function readModule(ts: TsApi, root: string, file: string, issues: string[]): string[] {
  const relativePath = normalizePath(root, file);
  const source = readFileSync(file, 'utf8');
  const result = collectImports(ts, source, relativePath);

  issues.push(...result.issues);

  const dependencies = result.imports
    .map((specifier) => resolveImport(root, file, specifier, issues))
    .filter((target): target is string => target !== undefined);

  return [...new Set(dependencies)].sort();
}

export function readGraph(root: string): GraphReadResult {
  const ts = loadTypeScript();
  const sourceRoot = realpathSync(resolve(root));

  const graph: DependencyGraph = new Map();
  const issues: string[] = [];

  for (const file of discoverFiles(sourceRoot)) {
    const relativePath = normalizePath(sourceRoot, file);

    graph.set(relativePath, readModule(ts, sourceRoot, file, issues));
  }

  return {
    graph,
    issues: [...new Set(issues)].sort(),
  };
}

/**
 * CLI entry point.
 */
function runCli(): void {
  try {
    const { graph, issues } = readGraph(fileURLToPath(SOURCE_ROOT));

    const violations = [...new Set([...issues, ...checkGraph(graph)])].sort();

    if (violations.length > 0) {
      console.error(`Architecture validation failed (${violations.length} issues):`);

      for (const violation of violations) {
        console.error(`  - ${violation}`);
      }

      process.exitCode = 1;
      return;
    }

    console.log(`Architecture checks passed (${graph.size} source modules).`);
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
