// Shadow policy: keep scripts/architecture/architecture.ts in CI until parity is verified.
const featureRoot = '^src/(?:(?:shared|modules/(?:auth|users))/)?';
const file = (path) => `^src/${path.replaceAll('.', '\\.')}$`;
const layer = (name) => (name.endsWith('.ts') ? file(name) : `${featureRoot}${name}/`);

const policies = {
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
};

// Explicit contracts that may cross a boundary in the type system, never at runtime.
const typeExceptions = {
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
};

const forbiddenPackages = {
  constants: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  models: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  dtos: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  services: ['express', 'mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken', 'node:fs'],

  controllers: ['mysql2', 'bcrypt', 'bcryptjs', 'jsonwebtoken'],
};

// Dependency Cruiser distinguishes type declarations and import()-style type queries.
const typeDependencies = ['type-only', 'type-import'];

function layerRules([name, allowed]) {
  const slug = name.replaceAll('.', '-');
  const permitted = [name, ...allowed].map(layer);
  if (name === 'repositories') permitted.push(file('shared/db/sql.ts'));
  const exceptions = (typeExceptions[name] ?? []).map(file);
  const from = { path: layer(name) };
  return [
    {
      name: `layer-${slug}`,
      severity: 'error',
      from,
      to: { path: '^src/', pathNot: permitted, dependencyTypesNot: typeDependencies },
    },
    {
      name: `layer-${slug}-types`,
      severity: 'error',
      from,
      to: {
        path: '^src/',
        pathNot: [...permitted, ...exceptions],
        dependencyTypes: typeDependencies,
      },
    },
  ];
}

const packageRules = Object.entries(forbiddenPackages).map(([name, packages]) => ({
  name: `packages-${name}`,
  severity: 'error',
  from: { path: layer(name) },
  to: {
    path: packages.map((pkg) =>
      pkg === 'node:fs' ? '^(node:)?fs(?:/promises)?$' : `(^|node_modules/)(@types/)?${pkg}($|/)`,
    ),
  },
}));

module.exports = {
  forbidden: [
    {
      name: 'mysql-driver-boundary',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/shared/db/' },
      to: { path: '(^|node_modules/)mysql2($|/)' },
    },
    {
      name: 'migration-boundary',
      severity: 'error',
      from: {
        path: '^src/',
        pathNot:
          '^src/shared/db/migrate\\.(ts|execute\\.ts|handlers\\.ts|history\\.ts|rows\\.ts|schema\\.ts|verify\\.ts)$',
      },
      to: {
        path: '^src/shared/db/migrate\\.(ts|execute\\.ts|handlers\\.ts|history\\.ts|rows\\.ts|schema\\.ts|verify\\.ts)$',
      },
    },
    {
      name: 'no-runtime-cycles',
      severity: 'error',
      from: { path: '^src/' },
      to: { circular: true, viaOnly: { dependencyTypesNot: typeDependencies } },
    },
    {
      name: 'no-unresolved',
      severity: 'error',
      from: { path: '^src/' },
      to: { couldNotResolve: true },
    },
    {
      name: 'no-imports-outside-src',
      severity: 'error',
      from: { path: '^src/' },
      to: { dependencyTypes: ['local'], pathNot: '^src/' },
    },
    {
      name: 'unregistered-layer',
      severity: 'error',
      from: { path: '^src/', pathNot: Object.keys(policies).map(layer) },
      to: {},
    },
    ...Object.entries(policies).flatMap(layerRules),
    ...packageRules,
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: 'specify',
    tsConfig: { fileName: 'tsconfig.json' },
  },
};
