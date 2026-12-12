# Changelog

## Unreleased

### Added

- Authenticated self-service profile and password updates, with existing tokens revoked after a password change.
- Per-account login throttling in addition to the IP limit.
- A bounded refresh-token cleanup command for an external production scheduler.

### Changed

- **API compatibility:** `POST /api/v1/users` returns `202 Accepted` with a fixed acknowledgement for both new and duplicate registrations. Clients must not depend on the previous `201` user body or `409` duplicate response; log in separately to receive a session.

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
