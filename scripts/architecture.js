import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const policies = {
  models: ['constants'],
  constants: [],
  dtos: ['models', 'constants'],
  repositories: ['models', 'constants', 'utils'],
  services: ['models', 'dtos', 'constants', 'utils'],
  controllers: ['dtos', 'constants', 'config', 'utils'],
  routes: ['middleware', 'constants'],
  middleware: ['models', 'dtos', 'constants', 'config', 'utils', 'middleware'],
  db: ['config', 'utils', 'db'],
  docs: ['config'],
  config: ['constants', 'config'],
  utils: ['constants', 'utils'],
};

export function checkGraph(graph, rules = policies) {
  const issues = [];
  const layer = (file) => file.split('/')[0];
  for (const [file, imports] of graph) {
    for (const target of imports) {
      const allowed = rules[layer(file)];
      if (allowed && layer(file) !== layer(target) && !allowed.includes(layer(target)))
        issues.push(`Forbidden dependency: ${file} -> ${target}`);
    }
  }
  const visited = new Set();
  const active = new Set();
  function visit(file, path = []) {
    if (active.has(file)) {
      issues.push(`Circular dependency: ${[...path, file].join(' -> ')}`);
      return;
    }
    if (visited.has(file)) return;
    active.add(file);
    for (const target of graph.get(file) ?? []) visit(target, [...path, file]);
    active.delete(file);
    visited.add(file);
  }
  for (const file of graph.keys()) visit(file);
  return issues;
}

export function readGraph(root) {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith('.js'),
  );
  const graph = new Map();
  const issues = [];
  const normalize = (file) => relative(root, file).split(sep).join('/');
  for (const file of files) {
    const path = join(file.parentPath, file.name);
    const source = readFileSync(path, 'utf8');
    const imports = [];
    // Narrow scanner for literal ESM import/export specifiers; use Knip/dependency-cruiser for full analysis.
    const pattern = /(?:\bfrom\s*|\bimport\s*(?:\(\s*)?)['"](\.[^'"\n]+)['"]/g;
    for (const [, specifier] of source.matchAll(pattern)) {
      const target = resolve(dirname(path), specifier);
      if (!existsSync(target)) {
        issues.push(`Unresolved import: ${normalize(path)} -> ${specifier}`);
        continue;
      }
      if (target.startsWith(`${root}${sep}`)) imports.push(normalize(target));
      else issues.push(`Source imports outside src: ${normalize(path)} -> ${specifier}`);
    }
    graph.set(normalize(path), imports);
  }
  return { graph, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { graph, issues } = readGraph(resolve('src'));
  issues.push(...checkGraph(graph));
  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  } else console.log(`Architecture checks passed (${graph.size} source modules).`);
}
