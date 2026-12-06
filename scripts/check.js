import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOTS = ['src', 'test', 'scripts', 'integration'];

const jsFiles = ROOTS.filter((root) => existsSync(root)).flatMap((root) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.js'))
    .map((entry) => join(entry.parentPath, entry.name)),
);

let hasErrors = false;

for (const file of jsFiles) {
  const { status } = spawnSync(process.execPath, ['--check', file], {
    stdio: 'inherit',
  });

  if (status !== 0) {
    hasErrors = true;
  }
}

if (hasErrors) {
  process.exit(1);
}
