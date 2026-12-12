# Verification record

## 2.1.0 release candidate

The [main CI run](https://github.com/Juliest88/mysql-node-express/actions/runs/48969788403) passed on commit [`612b463`](https://github.com/Juliest88/mysql-node-express/commit/612b463fb57ddf73f4ccc978cf3c4d56a9d1d081), before the version and release-documentation changes:

| Check                                 | Result                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------- |
| Application unit and API tests        | 134 passed; 100% source line, branch and function coverage              |
| MySQL and Redis integration           | Passed                                                                  |
| Docker image build and runtime smoke  | Passed: readiness, registration, login and authenticated profile lookup |
| Dependency audits and SBOM generation | Passed                                                                  |

The smoke uses disposable CI services in `NODE_ENV=test`; it does not verify production TLS. Coverage is restricted to application JavaScript under `src/`.

Before publishing `v2.1.0`, confirm that CI passes for the exact commit that will be tagged. After pushing the tag, verify the tag-triggered run and link that run in the GitHub Release and any updated tutorial. Do not move the `v2.0.0` tag.

## JavaScript v2.0.0 — tooling maintenance

Local verification on December 10, 2026, after the final coverage runner refactor:

| Check                     | Result                              |
| ------------------------- | ----------------------------------- |
| Unit and API tests        | 127/127 passed                      |
| MySQL integration tests   | 1/1 passed                          |
| Total automated tests     | 128/128 passed                      |
| Coverage regression tests | 11/11 passed (included in unit/API) |
| Failed or skipped tests   | 0                                   |
| Source line coverage      | 100%                                |
| Source branch coverage    | 100%                                |
| Source function coverage  | 100%                                |
| ESLint errors / warnings  | 0 / 0                               |
| Prettier                  | Passed                              |
| Syntax checks             | 47 files passed                     |
| Architecture checks       | 20 source modules passed            |
| OpenAPI project checks    | Passed                              |
| Static JavaScript types   | Passed                              |
| LCOV and HTML reports     | Generated                           |
| Root npm audit            | 0 reported vulnerabilities          |

The local command was:

```bash
make validate && make quality && make types && make integration
```

Coverage is restricted to application JavaScript files under `src/`. The gate also rejects missing source files. Coverage and dependency audits are not proof of security or correctness.

### Historical tooling changes

- Locked tooling installation via `npm ci --prefix tools`.
- Shared coverage thresholds, full source inventory, isolated report profiles and stale artifact cleanup.
- Eleven coverage regression tests, including CLI argument handling and missing source detection.
- CI reuses the quality run for coverage artifacts.
- API compatibility checks default to `v2.0.0`; select an older, distinct baseline when comparing against a moved tag.
- Node type declarations are aligned to major version 24 in both dependency trees; the tooling compiler remains at TypeScript 6.0.3. The application remains JavaScript.
- Dependabot checks both dependency trees and excludes incompatible major upgrades for these tools.

### Historical verification scope

The results above come from the supplied local test output, not a new run against archive commit `46541f704829a76134059c6e280fa23415a259bb`. The remote CI status, Docker build and extended analysis after the final coverage changes have not been independently verified here. Earlier extended analysis passed before the final coverage changes. The original release baseline had 116 unit/API tests and one MySQL integration test.

For a fresh verification, install both locked dependency trees and initialize disposable local MySQL and Redis services, then run:

```bash
npm ci
make tools-install
node scripts/setup.js
make db-up redis-up db-key migrate
make validate && make quality && make types && make integration
make dead-code && make duplicates && make architecture-deep
make api-lint-full && make deprecated-static
```

See [GitHub Actions](https://github.com/Juliest88/mysql-node-express/actions) for remote verification of a specific commit.
