# MySQL Node Express API

A small layered JavaScript REST API using Express 5, MySQL, JWT and bcrypt. Native ESM; Node.js 22 or later. No framework or ORM migration required.

## Setup

```sh
nvm use # optional, Node 22+
npm ci
cp .env-example .env
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Set the generated secret in `SECRET_JWT` and configure the database credentials in `.env`. Create the configured database if needed, then initialize its table:

```sh
mysql -u root -p -e 'CREATE DATABASE IF NOT EXISTS test_db;'
mysql -u root -p test_db < src/db/create-user-db.sql
npm run dev
```

Use a least-privileged application DB account in production. The schema script is non-destructive and does not migrate existing schemas. To provision the first admin, a trusted database administrator can promote an already registered user with `UPDATE user SET role = 'Admin' WHERE id = <verified_id>;` using the verified numeric ID. Review existing admin accounts before deployment because the previous public registration allowed admin roles.

- Swagger UI: http://localhost:3331/api-docs
- Liveness: http://localhost:3331/health (does not check DB readiness)
- Production: `npm start`
- Unit tests: `npm test`
- Syntax checks: `npm run check`
- Dependency review: `npm run deps:check` and `npm run security:audit` (network required)

## Architecture

```text
server.js (composition root, lifecycle, external adapters)
  app.js (application factory, HTTP middleware)
    routes/ -> controllers/ -> services/ -> repositories/ -> db/
    middleware/ (authentication, validation, error handling)
    config/ (validated environment, OpenAPI)
    utils/ (HTTP error and logging)
```

Services contain use cases and receive dependencies explicitly. Repositories encapsulate SQL and expose named operations rather than accepting arbitrary filters. Controllers translate HTTP input/output. The app factory does not connect to MySQL or listen on a port. Express 5 propagates rejected async handlers natively. Unit tests use injected doubles rather than a running database.

## API and deliberate compatibility changes

Existing route paths remain. Registration rejects `role`; new accounts are always SuperUser. Only Admin may patch/delete accounts, including their own. All authenticated users can still read user profiles, as in the original API; restrict this further if profiles are private. Listing returns at most 100 users by default, accepts `limit` (1–100) and `after` (last ID), and returns an empty array when no rows remain. Missing update/delete targets return 404. Successful update returns `{ "message": "User updated successfully" }` without raw database metadata. Invalid login returns one generic message. New passwords must be at least 8 characters and at most 72 UTF-8 bytes; existing short passwords still work at login. Cross-origin browser requests require an explicit `CORS_ORIGINS` allowlist. The rate limiter is process-local; for multiple replicas use a shared store and configure trusted proxy hops explicitly. No automatic password or schema migration is performed.

## Verification and remaining work

Eight dependency-free unit tests and syntax checks were executed successfully on Node 22.16.0. The npm registry was unreachable during refactoring: existing locked versions are retained, unused dependencies are removed, and the lockfile was regenerated offline. Latest versions, npm audit, npm ci, full HTTP/Swagger integration, MySQL integration and performance benchmarks have not been verified. Run these in a network-enabled environment before deployment. No production readiness claim is made.
