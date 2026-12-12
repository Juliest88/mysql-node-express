# Changelog

## 2.1.0

Changes since [v2.0.0](https://github.com/Juliest88/mysql-node-express/releases/tag/v2.0.0):

- Add optional Redis-backed rate limiting with separate global, login and registration counters. An unset or empty `REDIS_URL` keeps the single-process memory store.
- Bound Redis command and readiness waits, recover after a runtime disconnect, and return `503` when the configured Redis store is unavailable. Exceeded limits still return `429`.
- Run the built Docker image in CI and check readiness, registration, login and authenticated profile lookup against disposable MySQL and Redis services.
- Update mysql2 to 3.26.3, Helmet to 9.0.0, and the documentation and analysis tools. Share the server fixture between the lifecycle and Redis tests.

The API still uses `/api/v1`. See the [verification record](docs/verification.md) and [GitHub Releases](https://github.com/Juliest88/mysql-node-express/releases) for published tags.
