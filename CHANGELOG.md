# Changelog

## [Unreleased]

### Security and reliability

- Disable dependency lifecycle scripts during CI installation; retain native locale-independent string sorting for diagnostic ordering and mount the smoke-test public key read-only under the application directory.

### Internal and tooling

- Separate user persistence, administrator guards and transactional audit operations; centralize controller audit logging and request ID handling.
- Group shared observability and rate-limiting modules, with explicit middleware exports and unchanged metric and rate-limit behavior.
- Share architecture policy definitions between the TypeScript scanner and Dependency Cruiser without changing enforcement rules.
- Organize operational scripts by responsibility while preserving Make and npm commands. Direct source paths change; compiled database maintenance CLIs now live under `dist/scripts/database/`. Update direct invocation paths accordingly.

## [4.0.0] (2026-12-14)

### Breaking configuration and credential changes

- New and changed passwords must contain at least 15 characters; existing credentials can still be used to sign in.
- Production requires authenticated TLS Redis and an independent login-account HMAC secret. Review the current environment template before upgrading.
- Back up the database, apply migrations with the migration account, and verify readiness before serving traffic.

### Security and resilience

- Require an independent login-account HMAC secret; validate database adapter results at the persistence boundary.
- Enforce the minimum 15-character password policy on new credentials, retain legacy login compatibility, and persist security audit events transactionally.
- Require authenticated TLS Redis in production and exercise rate-limit operations in readiness checks. Keep concurrent readiness checks bounded and share in-flight checks.
- Select compatibility baselines separately from trusted waiver policy; reject invalid event metadata and missing commit history. Cover the shared CI helper with regression tests and CODEOWNERS.

### Performance and observability

- Use native bcrypt while preserving legacy password verification.
- Log shared readiness failures once per underlying check.
- Expose process CPU, in-flight HTTP requests, cumulative event-loop delay and dependency operation histograms, failure counters, acquisition timeouts and late releases.
- Provision Grafana panels for process saturation and dependency performance.

### Engineering and delivery

- Added repository-wide engineering, testing, security, performance, refactoring, API design and review standards.
- Configure Greptile to review against those standards without automatic approval.
- Build a non-root distroless runtime and retain the pinned CI security checks.

See [deployment guidance](README.md#security) and [verification records](docs/verification.md). The current production Redis requirements supersede the earlier single-instance memory-mode guidance below.

## [3.0.0]

### Breaking changes

- **Registration:** `POST /api/v1/users` now returns `202 Accepted` with the same acknowledgement for a new account or a duplicate email or username. It no longer provides a user object with `201` or a duplicate response with `409`. Sign in separately to obtain session tokens.
- **User roles:** the ordinary role is now returned as `Member` instead of `SuperUser`. Update client-side role checks. The legacy `SuperUser` input alias remains accepted on admin updates.

### Added

- Added logout and authenticated self-service profile and password updates. Password changes invalidate earlier access and refresh tokens.
- Added login limits per normalized account alongside IP limits, and a bounded command to remove expired refresh tokens.
- Added HTTP method and route-template labels to logs and metrics, plus a per-endpoint p95 panel in Grafana.

### Fixed

- A refresh token expiring during rotation is rejected without issuing a replacement. A successful rotation keeps the original session deadline.
- MySQL deadlocks return a safe `503`, without replaying a transaction. Admin updates serialize last-admin checks using a role index.

### Internal and tooling

- Migrated the application to TypeScript and organized auth and users by feature with explicit repository and service interfaces.
- Moved OpenAPI rule checks to Redocly while retaining local reference preflight. Aligned profile validation limits with the API specification.
- Preserved MySQL/Redis integration checks and Docker image smoke tests. Added real-MySQL coverage for concurrent password changes.

### Upgrade checklist

1. Back up the database. Stop old application writers before applying the role migrations, then run `make migrate` with the migration account.
2. Update registration clients and ordinary-role checks before switching traffic to the new version.
3. For production, configure a TLS Redis endpoint, or explicitly opt into in-memory rate limiting for a single instance. Access tokens now validate issuer and audience; use the bounded legacy window only if old tokens need a transition.
4. Schedule the expired-token cleanup once daily in production with a dedicated database account. See [deployment and cleanup instructions](README.md#refreshing-an-authenticated-session).

## [2.1.0]

### Added

- Rotating refresh tokens and `POST /api/v1/users/refresh`. The login response keeps the existing Bearer JWT field (`token`) and adds `refresh_token`. Refresh sessions expire seven days after login.
- Credential-version checks that invalidate older tokens after a password or email change.
- Optional Redis-backed rate limiting, a separate `/live` probe, and explicit trusted-proxy configuration.
- CI integration checks against MySQL and Redis and a smoke test of the built Docker image.

### Changed

- The default JWT lifetime is 15 minutes. Existing `JWT_EXPIRES_IN` settings are unchanged.
- Required MySQL and Redis operations use bounded timeouts. Configured Redis failures fail closed for rate-limited requests.
- Tightened API response limits and updated the OpenAPI contract, production grants, and rollout instructions.

### Upgrade

1. Back up the database. Run `make migrate` with the migration account before starting the new application. Existing installations need the credential-version and refresh-token migrations if they have not applied them.
2. For a separately provisioned production runtime account, grant table-scoped access to `refresh_tokens` after migration. See [production database grants](README.md#database-and-migrations).
3. Keep any existing `JWT_EXPIRES_IN` override intentionally. Clients that use refresh must serialize refresh requests and replace both tokens after each successful exchange.

[2.1.0]: https://github.com/Juliest88/mysql-node-express/compare/v2.0.0...v2.1.0
[3.0.0]: https://github.com/Juliest88/mysql-node-express/compare/v2.1.0...v3.0.0
[4.0.0]: https://github.com/Juliest88/mysql-node-express/compare/v3.0.0...v4.0.0
