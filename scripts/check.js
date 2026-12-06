import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
for (const root of ['src', 'test', 'scripts']) {
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.js')) continue;
    const result = spawnSync(process.execPath, ['--check', join(root, file)], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(1);
  }
}
