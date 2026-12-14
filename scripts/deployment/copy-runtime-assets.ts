import { cp, mkdir } from 'node:fs/promises';

const root = new URL('../../', import.meta.url);
const assets: readonly string[] = ['src/config/openapi.json', 'src/shared/db/migrations/'];

for (const asset of assets) {
  const destination = new URL(`dist/${asset}`, root);
  await mkdir(new URL('.', destination), { recursive: true });
  await cp(new URL(asset, root), destination, { recursive: asset.endsWith('/') });
}
