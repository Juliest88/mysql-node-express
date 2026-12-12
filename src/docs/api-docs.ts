import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Express } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

type MountApiDocsOptions = {
  scalarBundle?: string;
};

const spec: unknown = JSON.parse(
  readFileSync(new URL('../config/openapi.json', import.meta.url), 'utf8'),
);

const defaultScalarBundle = resolve(
  'tools/node_modules/@scalar/api-reference/dist/browser/standalone.js',
);

export function mountApiDocs(
  app: Express,
  { scalarBundle = defaultScalarBundle }: MountApiDocsOptions = {},
): void {
  app.get('/openapi.json', (_req, res) => {
    res.json(spec);
  });

  // Swagger's bundled UI may require inline styles/scripts. Scope relaxation to docs only.
  const docsHeaders = helmet.contentSecurityPolicy({
    directives: {
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      upgradeInsecureRequests: null,
    },
  });

  app.use(
    '/api-docs',
    docsHeaders,
    swaggerUi.serve,
    swaggerUi.setup(spec as swaggerUi.JsonObject, {
      customSiteTitle: 'MySQL Node Express | API Reference',
      swaggerOptions: {
        persistAuthorization: false,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: false,
      },
    }),
  );

  if (existsSync(scalarBundle)) {
    app.get('/reference/scalar.js', (_req, res) => {
      res.sendFile(scalarBundle);
    });

    app.get('/reference', docsHeaders, (_req, res) => {
      res
        .type('html')
        .send(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>API Reference</title></head><body><div id="app"></div><script src="/reference/scalar.js"></script><script>Scalar.createApiReference('#app', { url: '/openapi.json' });</script></body></html>`,
        );
    });
  }
}
