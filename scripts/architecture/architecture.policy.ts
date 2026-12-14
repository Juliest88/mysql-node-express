export type Rules = Readonly<Record<string, readonly string[]>>;

function freezePolicies(policies: Rules): Rules {
  return Object.freeze(
    Object.fromEntries(
      Object.entries(policies).map(([key, values]) => [key, Object.freeze([...values])]),
    ),
  );
}

export const LAYER_POLICIES: Rules = freezePolicies({
  'server.ts': ['bootstrap', 'config', 'db', 'infrastructure', 'utils'],
  bootstrap: ['app.ts', 'composition.ts', 'infrastructure', 'repositories', 'services', 'utils'],

  'app.types.ts': [],
  'composition.ts': ['services', 'middleware'],
  'app.ts': ['http', 'docs', 'middleware', 'constants', 'utils'],
  http: ['controllers', 'routes', 'middleware', 'constants', 'utils'],

  models: ['constants'],
  errors: [],
  ports: [],
  constants: [],
  dtos: ['models', 'constants'],
  repositories: ['models', 'constants', 'utils', 'errors'],
  services: ['models', 'dtos', 'constants', 'utils'],
  controllers: ['dtos', 'constants', 'config', 'utils'],
  routes: ['middleware', 'constants'],
  middleware: ['models', 'dtos', 'constants', 'config', 'utils', 'errors'],
  db: ['config', 'utils', 'errors'],
  infrastructure: ['config', 'utils', 'constants'],
  docs: ['config'],
  config: ['constants'],
  utils: ['constants', 'errors'],
});

// Explicit contracts that may cross a boundary in the type system, never at runtime.
export const CROSS_LAYER_TYPES: Rules = freezePolicies({
  bootstrap: ['shared/db/index.ts'],
  'app.ts': ['app.types.ts'],
  http: ['app.types.ts'],
  'app.types.ts': [
    'modules/auth/middleware/auth.middleware.types.ts',
    'shared/middleware/observability/observability.types.ts',
    'shared/middleware/rate-limit/rate-limit.ports.ts',
    'shared/ports/password-hasher.ports.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/users/services/user.ports.ts',
  ],
  'composition.ts': ['app.types.ts'],
  dtos: ['modules/auth/services/auth.types.ts'],
  services: ['shared/ports/auth-metrics.ports.ts', 'shared/ports/password-hasher.ports.ts'],
  controllers: [
    'modules/auth/middleware/auth.middleware.types.ts',
    'modules/users/models/user.types.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'modules/users/services/user.ports.ts',
    'modules/users/services/user.types.ts',
  ],
  routes: [
    'modules/users/controllers/user.controller.types.ts',
    'modules/auth/controllers/auth.controller.ts',
  ],
  middleware: [
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'shared/ports/auth-metrics.ports.ts',
  ],
  infrastructure: [
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'shared/ports/password-hasher.ports.ts',
  ],
  repositories: [
    'shared/db/index.ts',
    'modules/auth/services/auth.ports.ts',
    'modules/auth/services/auth.types.ts',
    'modules/auth/services/refresh-token.ports.ts',
    'modules/auth/services/refresh-token.types.ts',
    'modules/users/services/user.ports.ts',
    'modules/users/services/user.types.ts',
  ],
});

export const FORBIDDEN_PACKAGES: Rules = freezePolicies({
  constants: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  models: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  dtos: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  services: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  controllers: ['mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken'],
});
