import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const path = '.env';
const existing = existsSync(path) ? readFileSync(path, 'utf8') : '';
const parsed = parseEnv(existing);
const defaults = parseEnv(readFileSync('.env.example', 'utf8'));
const secretKeys = new Set(['DB_PASSWORD', 'DB_ROOT_PASSWORD', 'SECRET_JWT']);
const additions = [];
for (const [key, value] of Object.entries(defaults)) {
  if (Object.hasOwn(parsed, key)) {
    if (secretKeys.has(key) && !parsed[key]) {
      throw new Error(
        `Existing ${key} is empty; configure it without rotating existing DB credentials`,
      );
    }
    continue;
  }
  additions.push(`${key}=${secretKeys.has(key) ? randomBytes(48).toString('hex') : value}`);
}
if (additions.length || !existsSync(path)) {
  writeFileSync(path, `${existing.trimEnd()}\n${additions.join('\n')}\n`, { mode: 0o600 });
}
chmodSync(path, 0o600);
console.log('Local environment prepared; existing values preserved.');
