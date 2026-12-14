# MySQL Node Express API

A production-oriented REST API starter built with TypeScript, Node.js 24, Express 5, MySQL 8.4 and Redis. It demonstrates pragmatic layered architecture, explicit dependency injection, secure authentication, database migrations, automated testing and observability — without an ORM or a dependency injection framework.

[![CI](https://github.com/Juliest88/mysql-node-express/actions/workflows/ci.yaml/badge.svg)](https://github.com/Juliest88/mysql-node-express/actions/workflows/ci.yaml)
[![Release](https://img.shields.io/github/v/release/Juliest88/mysql-node-express?display_name=tag)](https://github.com/Juliest88/mysql-node-express/releases)
[![Source coverage gate](https://img.shields.io/badge/source%20coverage%20gate-100%25-brightgreen)](docs/verification.md)
![Node.js](https://img.shields.io/badge/Node.js-24%20LTS-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-5-000000?logo=express)
![MySQL](https://img.shields.io/badge/MySQL-8.4-4479A1?logo=mysql&logoColor=white)
![License](https://img.shields.io/badge/license-ISC-blue)

**Tutorial:** [Building a REST API with Node.js, Express and MySQL on DEV Community](https://dev.to/juliest88/how-to-build-rest-api-with-nodejs-express-and-mysql-31jk)

## Contents

- [Quick start](#quick-start)
- [Changelog](CHANGELOG.md)
- [Architecture](#architecture)
- [API reference](#api-reference)
- [Configuration](#configuration)
- [Database and migrations](#database-and-migrations)
- [Testing and quality](#testing-and-quality)
- [Security](#security)
- [Performance and observability](#performance-and-observability)
- [Container and CI](#container-and-ci)
- [Engineering review standards](#engineering-review-standards)
- [License](#license)

## Quick start

Requires Node.js 24 LTS, npm, Git, Make and Docker with Compose. Use `nvm use` if you have nvm installed.

```bash
git clone https://github.com/Juliest88/mysql-node-express.git
cd mysql-node-express
nvm use
make setup
make tools-install
make dev
```

`make setup` installs root dependencies, creates missing local secrets, starts MySQL and Redis, exports the MySQL public RSA key and applies migrations. `make tools-install` installs the separate tools from their committed lockfile and is required for the architecture checker and Redocly. It also supplies the optional Scalar bundle. Development and tests run TypeScript directly on Node 24; `make build` compiles deployable JavaScript and copies the OpenAPI and SQL assets to `dist/`.

Existing credentials and database volumes are preserved. An existing empty required secret causes setup to fail rather than silently rotating credentials. Do not remove `.env` or run `docker compose down -v` if you need the existing data.

| Interface                         | Address                              |
| --------------------------------- | ------------------------------------ |
| API                               | <http://localhost:3331/api/v1/users> |
| Readiness                         | <http://localhost:3331/health>       |
| Liveness                          | <http://localhost:3331/live>         |
| Swagger UI                        | <http://localhost:3331/api-docs/>    |
| Scalar (when bundle is installed) | <http://localhost:3331/reference>    |
| OpenAPI JSON                      | <http://localhost:3331/openapi.json> |

```bash
curl -i http://localhost:3331/health
```

Readiness returns HTTP 200 when the required MySQL schema is present and configured Redis is reachable, or HTTP 503 when a required dependency is unavailable. Liveness only checks that the HTTP process can respond. API documentation is disabled in production.

## Architecture

### Component diagram

The following diagram shows runtime collaborators, not direct JavaScript imports. The composition root wires dependencies explicitly.

```mermaid
flowchart TD
    Client[HTTP client] --> App[Express application]
    Server[server.ts] -. creates .-> App
    Server -. delegates .-> Bootstrap[bootstrap/build-app.ts]
    Bootstrap -. creates adapters .-> Repo[User repository]
    Server -. creates .-> DB[Database adapter / pool]
    Bootstrap -. creates .-> Passwords[Password adapter]
    Bootstrap -. creates .-> Tokens[JWT adapter]
    Bootstrap -. creates .-> Sessions[Refresh token service]
    Bootstrap -. wires .-> Compose[composition.ts]
    Compose -. injects .-> UserService[UserService]
    Compose -. injects .-> AuthService[AuthService]
    App --> Middleware[Security / validation / observability]
    Middleware --> UserRoutes[User routes]
    Middleware --> AuthRoutes[Auth routes]
    UserRoutes --> Auth[Authentication / authorization]
    Auth --> Tokens
    Auth --> Repo
    Middleware --> RateLimit[Rate-limit middleware / store]
    RateLimit --> Redis[(Redis in Redis mode)]
    UserRoutes --> UserController[User controller]
    UserController --> UserService
    UserService --> Repo
    UserService --> Passwords
    AuthRoutes --> AuthController[Auth controller]
    AuthController --> AuthService
    AuthService --> Repo
    AuthService --> Passwords
    AuthService --> Tokens
    AuthService --> Sessions
    Sessions --> Tokens
    Sessions --> RefreshRepo[Refresh token repository]
    RefreshRepo --> DB
    Repo --> AdminGuard[Admin guard]
    Repo --> Audit[Transactional audit]
    AdminGuard --> DB
    Audit --> DB
    Repo --> DB
    DB --> MySQL[(MySQL)]
```

| Component        | Responsibility                                              |
| ---------------- | ----------------------------------------------------------- |
| `server.ts`      | Composition root, adapters, startup and graceful shutdown   |
| `app.ts`         | Express factory, middleware composition and route mounting  |
| `modules/auth/`  | Login, refresh, logout, access tokens and session storage   |
| `modules/users/` | Registration, public user projection and admin operations   |
| `shared/`        | Database, Redis, errors, logging and common HTTP middleware |
| `config/`        | Validated environment settings and OpenAPI contract         |

### Login sequence

```mermaid
sequenceDiagram
    actor Client
    participant HTTP as Router / validation
    participant C as Auth controller
    participant S as AuthService
    participant R as Repository
    participant DB as MySQL
    participant P as Password adapter
    participant T as JWT adapter
    participant F as Refresh token service
    Client->>HTTP: POST /api/v1/users/login
    HTTP->>HTTP: No-store, IP limit, validation, account limit
    HTTP->>C: Validated credentials
    C->>S: login(credentials)
    S->>R: findCredentials(email)
    R->>DB: Parameterized SELECT
    DB-->>R: Credentials or no record
    R-->>S: User or undefined
    S->>P: compare(password, hash or dummy hash)
    P-->>S: Match result
    alt Invalid credentials
        S-->>C: INVALID_CREDENTIALS domain error
        C-->>Client: 401 via error middleware
    else Valid credentials
        S->>T: Sign user ID and credential version
        T-->>S: Access JWT
        S->>F: Issue refresh token
        F->>DB: Clean up expired account tokens and store new token hash via repository
        F-->>S: Refresh token
        S-->>C: Public user and token pair
        C-->>Client: 200 JSON
    end
```

### Engineering decisions

- **Repository and Service Layer:** separate persistence from use cases.
- **Factory and Dependency Injection:** create testable modules with explicit collaborators; no service locator.
- **Adapter and DTO:** isolate infrastructure and allowlist public fields.
- **Rule Registry:** OpenAPI project checks compose validation rules with `flatMap`; rules return issues rather than mutating a shared error array. Reference traversal remains iterative to avoid recursive stack overflow.
- **Fail fast and least privilege:** validate configuration early and restrict privileged operations.

See [architecture decisions](docs/architecture.md) and [engineering rules](AGENTS.md). Factory functions and object contracts are used instead of an unnecessary class hierarchy. Repository-specific row validators live alongside their SQL adapters in `repositories/*.rows.ts`; services consume validated records through ports, not raw database results.

### Project structure

```text
src/
  modules/
    auth/        Session routes, use cases, ports and adapters
    users/       User routes, use cases, models and persistence
  shared/
    db/          Connection pool, migration runner and SQL files
    infrastructure/ Redis adapter
    middleware/  Explicit public entry point and shared HTTP middleware
      observability/  Request tracking, metrics collection and Prometheus rendering
      rate-limit/     Rate limiter and Redis store contracts
    models/      Shared domain errors
    ports/       Cross-feature contracts
    errors/      Infrastructure errors
    constants/   Shared protocol and rate-limit constants
    utils/       Logging and HTTP error utilities
  bootstrap/     Adapter assembly, HTTP lifecycle and shutdown
  http/          Probes, rate-limit wiring and route mounting
  config/        Environment settings and OpenAPI
  docs/          API documentation mounting
  app.ts         Express application factory
  composition.ts Use-case wiring
  server.ts      Startup and lifecycle
test/            Unit, API and lifecycle tests
integration/     Real MySQL and Redis tests
scripts/         Operational and quality tools
  api/           OpenAPI preflight and compatibility checks
  architecture/  Dependency and naming checks
  coverage/      Coverage runner, analysis, policy and HTML report
  database/      Migrations, schema upgrade, cleanup and query plans
  deployment/    Runtime asset copying and container smoke checks
  monitoring/    Local monitoring provisioning
  performance/   HTTP benchmark
  utils/         Shared tooling helpers (locale-independent sorting)
  setup.ts       Local environment setup
tools/           Locked analysis-tool dependencies
monitoring/      Prometheus and Grafana configuration
bruno/           Example API requests
docs/            Architecture, engineering standards and verification
.github/         CI, security, Dependabot and CODEOWNERS
.greptile/       Repository-aware review configuration
```

Shared middleware exposes named runtime exports through
`src/shared/middleware/index.ts`. Observability and rate limiting keep their
implementation files and explicit submodule entry points together; type-only
contracts remain separate. User persistence keeps administrator guards and
transactional audit operations beside the main repository.

The scripts are grouped by responsibility. Prefer the existing Make and npm
commands over direct source paths; their names and arguments are unchanged.
See [tooling layout](tools/README.md#script-layout) for the entry points.

## API reference

All user endpoints have the prefix `/api/v1/users`.

| Method | Path relative to prefix | Access        | Success |
| ------ | ----------------------- | ------------- | ------- |
| POST   | `/`                     | Public        | 202     |
| POST   | `/login`                | Public        | 200     |
| POST   | `/refresh`              | Refresh token | 200     |
| POST   | `/logout`               | Refresh token | 204     |
| GET    | `/whoami`               | Authenticated | 200     |
| PATCH  | `/me`                   | Authenticated | 200     |
| PATCH  | `/me/password`          | Authenticated | 204     |
| GET    | `/`                     | Admin         | 200     |
| GET    | `/id/:id`               | Admin         | 200     |
| GET    | `/username/:username`   | Admin         | 200     |
| PATCH  | `/id/:id`               | Admin         | 200     |
| DELETE | `/id/:id`               | Admin         | 204     |

Registration returns the same `202 Accepted` acknowledgement for a new or already-used email or username. It never returns a user record. Clients must treat this as an acknowledgement and log in separately (previous versions returned `201` for a new account and `409` for duplicates). Registration rejects client-supplied roles and assigns `Member`, the ordinary non-administrative role. Provision administrators through a trusted database administration process. Administrators cannot delete or demote themselves, and concurrent writes cannot remove the last administrator. These rejected writes return 409.

Authenticated requests use `Authorization: Bearer <token>`. Login returns public user fields, an access JWT in `token`, and `refresh_token`. The [refresh flow](#refreshing-an-authenticated-session) does not require a Bearer access token. Listing returns an array and supports cursor pagination (`limit` 1–100, default 100; `after` default 0). An empty list is a successful response. When more results exist, the response includes a relative Link header with rel="next"; the JSON array contract is unchanged.

The [OpenAPI contract](src/config/openapi.json) defines request and response schemas. Swagger and optional Scalar share that contract. Registration, login, refresh, logout, readiness, and liveness explicitly opt out of the default Bearer requirement; refresh and logout still require a refresh token in the request body. Open `bruno/` in Bruno for sample requests; configure tokens locally and never commit credentials.

The user directory and changes to other accounts are restricted to administrators. Members can update their own `first_name`, `last_name`, or `age` with `PATCH /me`. To change a password, send `current_password`, `password`, and `confirm_password` to `PATCH /me/password`, then sign in again. Successful password changes invalidate all existing access and refresh tokens for that account. Existing API clients may need changes. Email normalization lowercases addresses rather than applying provider-specific alias rewriting; review legacy aliases before upgrading live data.

## Configuration

Use [.env.example](.env.example) as the local configuration reference. `make setup` generates missing secrets. Node loads the environment file natively; dotenv and nodemon are unnecessary.

| Settings                                                      | Purpose                                                                |
| ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `NODE_ENV`, `PORT`                                            | Runtime environment and port (3331 by default)                         |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_DATABASE` | Runtime database connection                                            |
| `DB_ROOT_PASSWORD`                                            | Local Compose database setup                                           |
| `DB_CONN_LIMIT`, `DB_QUEUE_LIMIT`, `DB_CONNECT_TIMEOUT_MS`    | Pool and connection limits                                             |
| `DB_OPERATION_TIMEOUT_MS`                                     | MySQL checkout, command or transaction deadline (default: 5 s)         |
| `DB_SERVER_PUBLIC_KEY`                                        | Local RSA authentication key                                           |
| `DB_TLS_CA`                                                   | Trusted CA file; required in production                                |
| `DB_MIGRATION_USER`, `DB_MIGRATION_PASSWORD`                  | Separate production migration credentials                              |
| `SECRET_JWT`, `JWT_ALGORITHM`, `JWT_EXPIRES_IN`               | Signing configuration                                                  |
| `JWT_ISSUER`, `JWT_AUDIENCE`                                  | Expected JWT scope; set the same values on all replicas                |
| `JWT_LEGACY_ACCEPT_UNTIL`                                     | Optional UTC cutoff for old unscoped tokens (at most seven days ahead) |
| `LOGIN_RATE_LIMIT_HMAC_SECRET`                                | Independent login-account quota secret (at least 32 bytes)             |
| `TRUST_PROXY_CIDRS`                                           | Explicit trusted reverse-proxy IP addresses or CIDRs                   |
| `REDIS_URL`, `REDIS_RATE_LIMIT_MODE`                          | Production TLS Redis; memory mode for development and test only        |
| `BCRYPT_ROUNDS`, `REQUEST_LIMIT`, `CORS_ORIGINS`              | Password and HTTP security controls                                    |
| `METRICS_TOKEN`                                               | Optional metrics credential; empty disables endpoint                   |

JWT supports HS256, HS384 and HS512 with algorithm-specific minimum secret lengths. Configuration is validated before server startup. Keep production credentials in an appropriate secret manager and use a hostname matching the database certificate.

## Database and migrations

Compose provisions MySQL and the database user. Only the migration runner creates application tables. `make setup` and `make dev` run the migration runner; after `make db-up` alone, extract the local key with `make db-key` and run `make migrate` before starting the API.

### Upgrading the ordinary user role

The ordinary role is now `Member` in the database and API responses. The new API accepts `SuperUser` as an input alias during transition; clients should send and expect `Member`. `Admin` is unchanged.

Before upgrading, back up MySQL and stop all application instances and other database writers. Use a migration account with `UPDATE` for the role backfill and keep MySQL strict mode enabled. Run `make migrate` with the new version, then start the new application. Existing migrations are unchanged; migrations 004–006 widen, backfill and narrow the enum. Do not roll back to an old binary against the narrowed enum without restoring the backup or applying a reviewed reverse migration.

### Indexing administrator lookups

Migration 007 adds the non-unique `ix_user_role_id (role, id)` index so the last-administrator check can find administrators without scanning the primary index. Apply `make migrate` before deploying the repository change. MySQL can build this secondary index while permitting reads and writes, but the DDL still needs metadata locks; allow for that when scheduling large-table migrations.

### Entity-relationship diagram

`refresh_tokens` references `user` and is cleaned up automatically when a user is deleted. `schema_migrations` independently records which SQL files were applied. `audit_events` stores durable security audit records without foreign keys that would remove history on user deletion.

```mermaid
erDiagram
    USER ||--o{ REFRESH_TOKENS : "owns"
    USER {
        int id PK
        varchar username UK
        char password
        varchar first_name
        varchar last_name
        varchar email UK
        enum role
        tinyint age
        int auth_version
        timestamp created_at
        timestamp updated_at
    }
    REFRESH_TOKENS {
        binary token_hash PK
        binary family_id
        int user_id FK
        int auth_version
        datetime expires_at
        tinyint used
    }
    AUDIT_EVENTS {
        bigint id PK
        int actor_id
        int target_id
        varchar event_type
        json changed_fields
        varchar request_id
        datetime created_at
    }
    SCHEMA_MIGRATIONS {
        varchar version PK
        char checksum
        timestamp applied_at
    }
```

The baseline defines unique username and email indexes and an age check. Password hashes are never selected by ordinary profile queries. Dynamic update identifiers come from an allowlist; query values use prepared statements.

```bash
make migrate
make db-status
make db-logs
make db-down
```

The migration runner uses a dedicated connection and database-specific advisory lock, verifies ordered SHA-256 checksums, and records successfully applied single-statement migrations. Known legacy schemas can receive missing timestamps without dropping rows. Unknown schemas require manual review; migration-time timestamps cannot reconstruct historical dates.

Migration jobs use database settings only. In production, set `NODE_ENV=production` and supply `DB_HOST`, `DB_DATABASE`, `DB_TLS_CA`, the runtime username `DB_USER` for comparison, and a distinct `DB_MIGRATION_USER` with `DB_MIGRATION_PASSWORD`. Omit the runtime password, JWT and rate-limit secrets, and Redis settings from the migration job. The server still requires its own configuration. Development and test migrations use the runtime account when both migration settings are absent. Usernames and `NODE_ENV` are trimmed. Passwords retain surrounding whitespace.

Never edit an applied migration. MySQL DDL commits implicitly, so take backups, stop writers for legacy upgrades, and design new migrations to be restart-safe. Local RSA authentication is not full transport encryption. Production requires TLS and separate migration credentials. Example grants for a newly provisioned database (adapt host/database names and verify privileges with your DBA). Grant the runtime account table access after the migration creates those tables:

```sql
-- Before migrations (REFERENCES is needed to create foreign keys).
GRANT SELECT, INSERT, UPDATE, CREATE, ALTER, INDEX, REFERENCES ON test_db.* TO 'migration_user'@'%';
-- After migrations.
GRANT SELECT, INSERT, UPDATE, DELETE ON test_db.user TO 'app_user'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE ON test_db.refresh_tokens TO 'app_user'@'%';
GRANT SELECT, INSERT ON test_db.audit_events TO 'app_user'@'%';
```

## Testing and quality

Native Node.js tests, Supertest HTTP tests and a separate integration suite using real MySQL and Redis cover application behavior. Native V8 coverage generates LCOV and a standalone HTML report without c8 or Istanbul.

```bash
make setup
make tools-install
make verify-integration
```

`make quality` enforces the source coverage thresholds and also generates the reports. `make coverage-report` generates reports without enforcing the gate. Open `coverage/index.html` for the HTML report and `coverage/lcov.info` for editor integration. Integration test files run serially because they share a database; concurrent operations inside individual tests remain concurrent. Use only disposable local MySQL and Redis services for integration tests; verify the selected targets before running tests or schema upgrades. Never use production credentials or data. Docker is resolved through the standard environment; no fixed installation path is required. `make validate` includes TypeScript checking for application code, scripts, and tests; `make verify` also enforces the coverage gate.

| Command                             | Purpose                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `make test`                         | Unit and API tests                                                                        |
| `make quality`                      | Source coverage gate: 100% lines, branches and functions                                  |
| `make coverage-integration`         | Include real database execution                                                           |
| `make architecture`                 | TypeScript AST-based source dependency checks and cycles                                  |
| `make api-lint`                     | Local OpenAPI preflight and Redocly                                                       |
| `make deprecated`                   | Fail tests on emitted Node deprecation warnings                                           |
| `make dead-code`                    | Knip unused-code analysis                                                                 |
| `make duplicates`                   | jscpd analysis of source, scripts, unit and integration tests                             |
| `make architecture-deep`            | Dependency Cruiser source dependency graph                                                |
| `make architecture-parity`          | Dependency Cruiser and comparison fixtures for both architecture scanners                 |
| `make deprecated-static`            | Static deprecated Node API checks                                                         |
| `make types`                        | TypeScript type checking                                                                  |
| `make api-lint-full`                | Local preflight followed by Redocly OpenAPI validation                                    |
| `make api-lint-parity`              | OpenAPI tooling regression fixtures                                                       |
| `make api-html`                     | Static API documentation                                                                  |
| `make api-breaking BASE_REF=v2.0.0` | API compatibility comparison using locally installed oasdiff; choose an existing baseline |
| `make audit`                        | Root npm dependency audit                                                                 |
| `make outdated`                     | Dependency version status                                                                 |

Both `make tools-install` and `make scalar` use the committed tools lockfile (`npm ci --prefix tools`). Dependency upgrades are separate, reviewed changes. The architecture checker depends on the locked TypeScript compiler in `tools/`. The local OpenAPI preflight rejects external references before Redocly can resolve them and rejects circular reference chains. Redocly validates operations, path parameters and request bodies. The quality gate rejects missing application source files as well as insufficient native coverage.

### Expanded duplication and maintainability checks

```bash
make duplicates
```

OpenAPI JSON, lockfiles, generated coverage and dependency directories are excluded by the current duplicate-detection configuration.

To check cyclomatic complexity, nesting, function length and parameter count across project code:

```bash
npx eslint src scripts test integration \
  --rule 'complexity: ["error", 10]' \
  --rule 'max-depth: ["error", 3]' \
  --rule 'max-lines-per-function: ["warn", {"max": 50, "skipBlankLines": true, "skipComments": true}]' \
  --rule 'max-params: ["warn", 4]' \
  --max-warnings 0
```

These stricter limits are an additional diagnostic, not the current default lint policy.

See [verification records](docs/verification.md) for dated results and their scope. Check the CI run for the exact commit before relying on a result. Coverage of application TypeScript does not measure shell scripts or prove security.

## Security

The application uses Helmet, configurable CORS, request body limits, rate limits, parameterized SQL, bcrypt, JWT algorithm restrictions, role-based authorization, safe DTOs and centralized error handling. Login compares against a runtime-generated dummy hash when the account is absent. Public registration cannot assign an administrative role. New passwords (registration, admin reset, and self-service changes) must have at least 15 characters and at most 72 UTF-8 bytes. Existing shorter passwords can still authenticate until changed.

### Durable security audit

Migration 008 creates the `audit_events` table. Admin updates, admin deletions
and successful self-service password changes persist actor ID, target ID, event
name, changed field names, the server request ID and database timestamp in the
same transaction as the mutation. No credentials or field values are recorded.
A failed audit insert rolls back the mutation. The runtime account needs
SELECT and INSERT on this table, not UPDATE or DELETE; the separate migration
account provisions the table. Protect retention and export to a separately
controlled audit sink as required. Controller log messages are operational
signals, not the authoritative audit record.

### Session invalidation

Apply the database migration with `make migrate` before starting this version. Startup refuses a database missing the credential version, refresh-token storage or the current role schema; runtime readiness reports it as unavailable. The application never runs migrations automatically. Roll out the updated application to all replicas before relying on session invalidation; do not leave old workers serving protected traffic.

Admin updates that include a password, email or role invalidate all earlier tokens for that account. Other profile edits do not invalidate sessions. Account deletion prevents further authenticated requests for that account. JWTs now verify issuer and audience, in addition to the signing algorithm and expiry. Keep `JWT_ISSUER` and `JWT_AUDIENCE` consistent across the deployment. To keep old unscoped access tokens working temporarily, set an explicit `JWT_LEGACY_ACCEPT_UNTIL` UTC timestamp (format `YYYY-MM-DDTHH:mm:ssZ`). Otherwise clients can refresh to obtain a scoped access token or sign in again.

### Refreshing an authenticated session

`POST /api/v1/users/login` returns `token` (the Bearer access token) and
`refresh_token`. The access token expires after 15 minutes by default (maximum one hour in production); an
existing `JWT_EXPIRES_IN` setting still takes precedence. A refresh session
expires seven days after login, even if it is refreshed in the meantime.

Send `{"refresh_token":"..."}` to `POST /api/v1/users/refresh` without a
Bearer header. Store both returned tokens together, replacing the previous
pair. Serialize refresh requests; reusing a consumed refresh token revokes
the corresponding refresh session. If refresh returns 401, sign in again. If refresh returns 503, the connection is
lost, or the response cannot be read, the outcome may be unknown: do not
automatically retry the old refresh token. Discard the old pair and sign in
again. The server attempts to reconcile a lost database acknowledgement using
only the exact new token generated by the same in-flight request; if it cannot
confirm the rotation, it fails closed. Reauthentication creates a new family,
not recovery of the original session. Reuse detection remains strict.
Send the same request shape to `POST /api/v1/users/logout` to revoke that refresh
session. Logout returns 204 for an already revoked or unknown well-formed token.
Discard both tokens locally; an already-issued access JWT can still be used until
its expiry. A password or email change invalidates older tokens for the account.

Run `make migrate` before starting this version. Only refresh-token hashes
are stored. Login removes a user's expired rows. To clean up inactive accounts,
schedule one non-overlapping daily job against the primary MySQL database:

```sh
npm run db:cleanup-refresh-tokens
# Or, using the production image:
node dist/scripts/database/cleanup-refresh-tokens.js
```

The job accepts `--batch-size` (1–1000, default 1000) and `--max-batches`
(1–100, default 20). Pass arguments to npm after `--`. The delete condition and ordering match the
expiry index, and each statement commits independently. Only rows expired by the database's
UTC clock are deleted. Live tokens, including already-used rows needed for
reuse detection, are retained. The JSON report includes `deleted`, `batches`
and `limitReached`. If the limit is reached regularly, run more frequently
or increase the batch budget; a full last batch does not prove rows remain.
Failures exit nonzero. Next run can safely resume after any committed batches.

Set `NODE_ENV=production` and provide the standard `DB_*` environment/config
(including `DB_TLS_CA`) to the image job. Use a dedicated account with
`SELECT, DELETE` on `refresh_tokens`; it needs neither JWT nor Redis secrets.
Do not schedule this command on each API replica.

For a Docker-based deployment, configure the scheduler to run the following
command at 03:00 UTC daily (`0 3 * * *` in a UTC cron scheduler), with overlapping
runs disabled. Set `API_IMAGE`
to the locally available release image. Store the dedicated database credentials
in an owner-only env file (mode `0600`) and set `DB_TLS_CA=/run/secrets/mysql-ca.pem`
there. Mount the CA certificate read-only:

```sh
docker run --rm --pull never \
  --env-file /etc/mysql-node-express/cleanup.env \
  --env NODE_ENV=production \
  --mount type=bind,src=/etc/mysql-node-express/mysql-ca.pem,dst=/run/secrets/mysql-ca.pem,readonly \
  "$API_IMAGE" node dist/scripts/database/cleanup-refresh-tokens.js
```

Use a runner that can reach the primary database. Alert on a nonzero exit and
on repeated `limitReached: true`. Do not include the API's JWT or Redis
credentials in the job's environment.

### Distributed rate limiting

Local setup starts Redis alongside MySQL. Set `REDIS_URL=redis://127.0.0.1:6379` for local development; for process-local counters in development or test, set `REDIS_URL=` in `.env` and leave `REDIS_RATE_LIMIT_MODE` unset (or explicitly set it to `memory`). Unsetting `REDIS_URL` in the shell alone does not override a value loaded from `.env`. Shell environment variables take precedence over `.env`, so clear any non-empty shell override as well. Explicit memory mode with a non-empty effective `REDIS_URL` causes a configuration error. Production requires `REDIS_URL` using `rediss://` with a trusted TLS endpoint. Production rejects memory mode, including single-instance deployments. Production also requires Redis authentication in the URL; use a dedicated, least-privilege ACL user and restrict network access. All replicas of this API must use the same Redis database; dedicate it to one deployment so rate-limit keys do not collide with other deployments.

Global IP, authenticated user, login IP, login account, registration, refresh and logout counters have separate key prefixes. Login allows 10 requests per IP per 15 minutes and five validated attempts per normalized email per five minutes, including unknown accounts. The account key is a keyed digest, not an email address. All replicas must use the same independent `LOGIN_RATE_LIMIT_HMAC_SECRET` (at least 32 bytes). Provision it before deployment; switching from the old JWT-derived counters starts new account counters. Subsequent JWT key changes do not reset these counters. The short account window is a rate limit, not a persistent lockout. If configured Redis cannot connect at startup, startup fails after bounded retries. After startup, the client keeps reconnecting with capped backoff. Readiness checks exercise the actual Redis limiter scripts in all seven counter
namespaces (including `ratelimit:authenticated:*`), with short-lived reserved
probe keys. ACLs must permit script loading/execution and the script's PTTL,
SET and INCR commands on those namespaces. Readiness and rate-limited requests
return `503` when Redis cannot respond or lacks the necessary quota permissions; commands have a one-second client-side timeout, including the wait for replies. Requests fail closed rather than silently using independent local counters, and an exceeded limit still returns `429`. Redis is used only for rate limiting in this phase, not as a user-data cache or session store.

Run `make redis-up`, `make redis-status` or `make redis-down` to manage the local service. `make integration` includes a real Redis shared-counter test; start both databases first. See [verification records](docs/verification.md) for the distinction between local unit/API checks and real-service integration results.

Never commit `.env`, certificates or generated monitoring credentials. Production should use restricted database grants, HTTPS at a trusted ingress, secret management, an appropriate shared rate-limit store and explicitly configured proxy trust. Metrics and probes sit outside the general API rate limiter. Restrict access at the network boundary where appropriate.

### Database operation limits

On deadline expiry the API returns `503`. It releases any late, unused pool checkout and destroys a connection with a timed-out command rather than reusing it. It does not automatically retry timed-out writes: a statement may already have reached MySQL. The deadline applies per checkout or command, not to the whole HTTP request.

Internationalized email domains are stored in their ASCII IDNA form. Unicode local parts (before `@`) remain unsupported.

### Reverse proxies and health probes

Leave `TRUST_PROXY_CIDRS` empty for direct connections. Set it only to the comma-separated IP addresses or CIDRs of the reverse proxies you operate or explicitly trust in the deployed request path. Configure the edge to sanitize forwarded headers and restrict direct access to the origin. Do not use broad networks shared with clients. See [Express behind proxies](https://expressjs.com/en/guide/behind-proxies/).

- `GET /live` is a liveness probe for the HTTP process. It does not query MySQL or Redis.
- `GET /health` remains the readiness probe and returns `503` if a required dependency is unavailable. The Docker image's health check and CI smoke continue to check readiness. Use `/live` for an orchestrator's restart-oriented liveness probe so a dependency outage is not treated as a dead process.

```bash
npm audit
npm audit --prefix tools
make security
make image-scan
make sbom
```

The security and image scan targets require local Semgrep, Gitleaks and Trivy executables. SBOM generation uses npm's CycloneDX support. Scans and coverage do not prove the absence of vulnerabilities. Dependabot alerts on the default branch may differ from local audits of a feature branch.

## Performance and observability

### Local diagnostics

Start the server in a separate terminal, then run:

```bash
make benchmark
BENCH_REQUESTS=1000 BENCH_CONCURRENCY=25 make benchmark
make explain
```

The benchmark defaults to GET `/health` (including a database ping), 500 requests, concurrency 10 and warmup equal to concurrency. It accepts local HTTP(S) targets only; write methods require explicit `BENCH_ALLOW_WRITES=true`. Use disposable data for any write benchmark. Latency statistics cover successful requests; failures, throughput and client event-loop delay are also reported. This is not a production capacity test. API rate limits can cause 429 responses.

The SQL diagnostics inspect required indexes and execution plans for pagination and lookup queries. Small tables may legitimately use scans. Use representative disposable data for meaningful measurements.

### Monitoring topology

```mermaid
flowchart LR
    Client[HTTP client] --> API[Express API]
    API --> DB[(MySQL)]
    API --> Redis[(Redis)]
    API --> HTTPMetrics[HTTP request tracking]
    HTTPMetrics --> Logs[Winston logs]
    HTTPMetrics --> Collector[Request histograms and in-flight count]
    API --> AuthMetrics[Auth counters]
    Collector --> Renderer[Prometheus renderer]
    AuthMetrics --> Renderer
    Process[Process metrics] --> Renderer
    DB --> DependencyMetrics[Dependency metrics]
    Redis --> DependencyMetrics
    Renderer --> Endpoint[Protected /metrics]
    DependencyMetrics --> Endpoint
    Prometheus[Prometheus] -->|Authenticated scrape| Endpoint
    Grafana[Grafana] -->|Queries| Prometheus
```

HTTP request logs include the request ID, method, registered route template, status and duration. For example, a user lookup is labeled with `/api/v1/users/id/:id`, not the actual ID. The `http_request_duration_seconds` histogram has `method`, `route` and `status` labels. Requests that end before reaching a registered route use `route="unmatched"`. Neither the logs nor metrics use raw URLs or query strings. Metrics are process-local and reset on restart. The protected `/metrics` endpoint also exposes `users_registered_total`, `login_success_total`, and `login_failure_total`. Login failures count invalid credentials, not malformed requests, rate limits or dependency errors. The counters have no user-level labels.

```bash
make monitoring
```

Restart the development server if monitoring setup generated a new token. Grafana runs at <http://localhost:3002> and Prometheus at <http://localhost:9090>. Grafana's username is `admin`; the initial password is in `.local/grafana-password`. Do not share it. Changing that file does not reset an existing Grafana account.

The provisioned dashboard includes HTTP latency, throughput, errors, in-flight requests, CPU and event-loop saturation, plus dependency latency, throughput and failures. Dependency histograms distinguish MySQL pool acquisition from Redis commands; they do not measure SQL execution or the entire rate-limiter operation. The MySQL timeout and late-release counters help diagnose pool pressure. Event-loop delay and utilization are cumulative since process start, not rolling percentiles. Confirm the scrape target is UP at <http://localhost:9090/targets> before interpreting panels; rate-based panels require multiple samples and activity.

If the API reports `DB_SCHEMA_NOT_READY` locally, run `make migrate` against the intended development database, then restart the API. Do not use the production database for integration or smoke tests.

The optional Compose stack uses Docker Desktop's `host.docker.internal`; Linux may need host-gateway configuration. Its interfaces bind to loopback. Default image tags are intended for local experimentation; pin approved images for reproducible deployments. Stop it with `make monitoring-down`.

## Container and CI

```bash
make image
```

The Dockerfile shares a digest-pinned Node 24 build base between dependency installation and compilation. A separate digest-pinned distroless Node 24 runtime on Debian 13 runs the compiled application as UID/GID 65532 with production dependencies only. The application validates production database TLS settings. Mount trusted CA files read-only, inject secrets at runtime, and run migrations separately before starting the API.

GitHub Actions installs both locked dependency trees, runs validation and coverage, exports coverage artifacts, runs integration tests with MySQL and Redis, audits production dependencies, exports an SBOM and builds the image. A smoke check then runs that same image against the disposable CI services and verifies readiness, registration, login, token refresh, authenticated profile lookup and logout. It uses `NODE_ENV=test` for the CI services' local transport; it does not validate production TLS. Run `make image-smoke` only against a disposable Compose stack: the smoke registers a uniquely named test account. Dependabot checks root and tools npm dependencies, GitHub Actions and Docker images weekly, with a seven-day cooldown for version updates. Docker Node major upgrades require explicit review. Node type declarations are kept on major version 24, and the tooling TypeScript compiler is kept below version 7 until compatibility is verified. The quality run also produces the LCOV and HTML artifacts, avoiding a separate coverage test run. CI runs both architecture scanners. The API compatibility gate compares pull requests with their base commit, pushes with the previous commit, and newly created branches with the default branch. Waivers are read independently from the default branch policy: its PR base SHA, its previous tip on default-branch pushes, or its current remote tip for other branches. OpenAPI lint starts with a local preflight, then runs Redocly once. CI also runs Knip dead-code detection, jscpd duplication checks, API lint parity tests, schema-upgrade checks and a Trivy scan of the built image. The separate Security workflow runs Semgrep, Gitleaks and the event-aware compatibility check. Other optional deep quality checks are available locally.

### Compatibility policy approvals

The CI gate reads waiver policy from the default branch, independently of
feature-branch history. For PRs targeting the default branch it uses the PR
base SHA; for pushes to the default branch it uses the previous tip. For
other branches it uses the remote default-branch tip. The baseline script rejects
unsupported events, malformed event inputs, and missing commit history rather than
falling back to an untrusted policy. Independent approval
requires enforced default-branch protection and independent code owners. Merge a policy-only PR containing narrowly scoped waivers before submitting the API change; remove obsolete waivers in a later policy-only PR.
Enable required reviews from code owners, stale-approval dismissal, required
status checks, and no bypass on the main branch. CODEOWNERS is not sufficient
without enforced settings and an independent reviewer with write access; add
that reviewer to the policy owners. Protect both the workflow and its
`scripts/api/api-compatibility-baseline.sh` helper with the same independent review
requirement. GitHub uses CODEOWNERS from the PR base branch, so the ownership
rule must be present on the protected default branch before it can enforce
review of subsequent changes to the helper.

### Runtime container

The production stage uses the digest-pinned nonroot Node.js 24 distroless
image on Debian 13. npm and build tools stay in the build stages. The final
container intentionally has no shell or package manager. Operational commands
must use Node directly, and the healthcheck uses exec form. Keep both build
and runtime base digests updated.

## Engineering review standards

[AGENTS.md](AGENTS.md) indexes the shared engineering and review standards.
The version-controlled [.greptile configuration](.greptile/config.json) uses
the same documents for PR reviews; Greptile automatic approval is disabled.

Review findings against the current commit and repository context. A passing CI run,
coverage threshold, or automated review score is not a substitute for checking
security invariants, trusted inputs and actual branch-protection enforcement.

## License

ISC. See the [LICENSE](LICENSE) file and the declaration in [package.json](package.json).
