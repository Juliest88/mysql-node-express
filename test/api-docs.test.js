import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import express from 'express';
import request from 'supertest';

import { mountApiDocs } from '../src/docs/api-docs.js';

test('Scalar routes are served only when a local bundle is installed', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'mysql-docs-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const scalarBundle = join(directory, 'scalar.js');
  const missing = express();
  mountApiDocs(missing, { scalarBundle });
  await request(missing).get('/reference').expect(404);
  writeFileSync(scalarBundle, '// fixture bundle');
  const app = express();
  mountApiDocs(app, { scalarBundle });
  const page = await request(app).get('/reference').expect(200);
  assert.match(page.text, /Scalar.createApiReference/);
  assert.match(page.text, /\/openapi.json/);
  await request(app).get('/reference/scalar.js').expect(200, '// fixture bundle');
});
