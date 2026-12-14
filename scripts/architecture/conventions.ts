import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkSourceNames(paths: readonly string[]): string[] {
  return paths.flatMap((path) => {
    const parts = path.split('/');
    const name = parts.at(-1) ?? '';
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*)*\.ts$/.test(name)) {
      return [`${path}: use lowercase kebab-case TypeScript filenames`];
    }
    if (parts.includes('constants') && !/\.(constants|types)\.ts$/.test(name)) {
      return [`${path}: constants directory requires .constants.ts or .types.ts`];
    }
    if (name.endsWith('.port.ts') || (parts.includes('ports') && !name.endsWith('.ports.ts'))) {
      return [`${path}: dependency ports require .ports.ts`];
    }
    return [];
  });
}

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && entry.name.endsWith('.ts') ? [path] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../src/', import.meta.url));
  const issues = checkSourceNames(sourceFiles(root).map((path) => relative(root, path)));
  if (issues.length) {
    console.error(issues.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Source naming conventions passed.');
  }
}
