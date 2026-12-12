import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { test } from 'node:test';

import type { Express } from 'express';
import express from 'express';
import request from 'supertest';

import { mountApiDocs } from '../src/docs/api-docs.ts';

/** Creates an isolated temp directory and schedules cleanup when the test finishes. */
const createTempDir = (t: TestContext): string => {
  const dir = mkdtempSync(join(tmpdir(), 'mysql-docs-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** Creates an Express app with API docs mounted against the given bundle path. */
const createDocsApp = (scalarBundle: string): Express => {
  const app = express();
  mountApiDocs(app, { scalarBundle });
  return app;
};

test('Scalar routes are served only when a local bundle is installed', async (t) => {
  const directory = createTempDir(t);
  const scalarBundle = join(directory, 'scalar.js');

  await request(createDocsApp(scalarBundle)).get('/reference').expect(404);

  writeFileSync(scalarBundle, '// fixture bundle');
  const app = createDocsApp(scalarBundle);

  const page = await request(app).get('/reference').expect(200);
  assert.match(page.text, /Scalar.createApiReference/);
  assert.match(page.text, /\/openapi.json/);

  await request(app).get('/reference/scalar.js').expect(200, '// fixture bundle');
});
