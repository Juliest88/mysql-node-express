# MySQL Node Express API

Express 5 REST API with native ESM, MySQL 8.4, JWT, bcrypt and explicit dependency injection.

## Local development

Requirements: Node.js 24 LTS, npm, Docker Desktop with Compose, and Make.

```sh
nvm use
make setup
make dev
```

`make setup` installs locked dependencies, creates missing local environment settings, starts MySQL, copies its public RSA key from the local container, and records the schema baseline. Existing `.env` values and database volumes are preserved. If an existing secret is empty, setup stops rather than silently rotating credentials. Do not delete `.env` or run `docker compose down -v` if you need existing data.

- API: http://localhost:3331/api/v1/users
- Swagger: http://localhost:3331/api-docs
- Readiness: http://localhost:3331/health (200 when the DB ping works; 503 on failure)

## Development commands

| Command                | Purpose                                                                |
| ---------------------- | ---------------------------------------------------------------------- |
| `make fix`             | Apply ESLint and Prettier fixes                                        |
| `make validate`        | Formatting, lint, syntax, tests and dependency audit                   |
| `make coverage`        | Native Node coverage                                                   |
| `make coverage-report` | Native coverage and LCOV export to `coverage/lcov.info`                |
| `make integration`     | Explicit MySQL integration test; use a disposable development database |
| `make migrate`         | Apply/record the initial schema baseline                               |
| `make db-down`         | Stop MySQL without deleting the volume                                 |
| `make db-status`       | Show database status                                                   |

Coverage is reported by the native runner; files never loaded may not appear. The HTTP tests import the application and its adapters to broaden coverage. LCOV can be viewed with an editor coverage extension. No HTML generator is included. `c8` was removed to avoid its vulnerable dependency chain; audit must be rerun with registry access.

## Architecture

```text
server.js (composition root and lifecycle)
  app.js (HTTP application factory)
    routes -> controllers -> services -> repositories -> database pool
    middleware (authentication, validation, errors)
    config (validated environment)
```

The repository owns parameterized SQL. Services own use cases, controllers translate HTTP input and output, and the composition root provides the real password and JWT adapters. Password comparison always uses the runtime-generated dummy hash when credentials are absent. Express 5 handles rejected asynchronous handlers without wrappers.

## API policy

Public registration and login are unchanged in path. Registration rejects supplied roles and the repository always inserts `SuperUser`. Authenticated users may access their own profile through `/whoami`. Listing, ID/username lookup, update and deletion now require `Admin` to protect private profile data. This is a deliberate access-policy change. Admin provisioning is a trusted database-administration operation: promote a verified account by numeric ID, and review any existing Admin accounts created before the fix.

List pagination uses `limit` 1–100 (default 100) and `after` (default 0). Responses retain the existing array format. Successful registration returns 201, update returns the updated user, and deletion returns 204. Invalid input returns 400, missing credentials 401, forbidden access 403, missing resources 404, duplicate users 409. Password hashes are never selected for normal profile reads. Email normalization now lowercases rather than applying provider-specific alias rewriting; review legacy email aliases before changing live account data.

## Database and production security

The schema lives in `src/db/migrations/001-users.sql`. The initial Docker setup runs the same SQL file. `make migrate` records a checksum under a MySQL advisory lock; for existing tables it checks required column names before recording the baseline. It does not establish full schema parity or upgrade legacy tables automatically. Review existing types, indexes and constraints separately before adopting it for a production database. MySQL DDL is not transactional; future migrations should be deliberately implemented and reviewed.

For local Docker the trusted RSA public key protects authentication without permitting automatic public-key retrieval. It does not encrypt all traffic. In production set `NODE_ENV=production`, configure a trusted CA file through `DB_TLS_CA`, and use a database host matching the certificate. TLS verification is enabled and Swagger is disabled. The application DB account should not have migration privileges in production. Use a separately authorized migration account and an external secret manager. Configure reverse proxy trust and distributed rate limiting explicitly when deploying multiple replicas. Review HTTPS, logging and backup policies before launch.

## Verification

The original 8 tests and 2 additional configuration tests were executed in the review environment (Node 22.16); all 10 passed. JavaScript syntax checks passed. The lockfile was reconciled offline. The environment has no npm registry connectivity or Docker daemon, so HTTP tests, MySQL integration, formatting/lint with installed dependencies, final npm audit, Node 24 execution and CI remain to be verified locally. Run `make fix`, `make validate`, `make coverage-report`, `make setup` and `make integration` on Node 24. No measured performance or production readiness claim is made.
