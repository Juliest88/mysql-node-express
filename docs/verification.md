# Verification record

## v4.0.0 release candidate — December 14, 2026

GitHub CI and Security workflows passed on merged main commit
[`08df80b`](https://github.com/Juliest88/mysql-node-express/commit/08df80b474528b45df3c6e05d440cda1278a1e10).
The native-sort refactor passed 296 local tests with 100% application coverage,
architecture and OpenAPI parity, naming, duplicate and dead-code checks.
The preceding CI-hardening branch also passed clean installs with lifecycle
scripts disabled, 19 real MySQL/Redis integration tests, schema upgrade,
Docker build and container smoke locally. These records do not establish
production TLS behavior or resolve the deferred risks in
[technical debt](technical-debt.md).

## Script organization — December 14, 2026

Local verification of [`1ba7c8a`](https://github.com/Juliest88/mysql-node-express/commit/1ba7c8a)
on `refactor/scripts-organization`:

| Check                                                    | Result              |
| -------------------------------------------------------- | ------------------- |
| Unit/API and tooling regression tests                    | 296/296 passed      |
| Real MySQL and Redis integration                         | 19/19 passed        |
| Application line / branch / function coverage            | 100% / 100% / 100%  |
| TypeScript, ESLint, Prettier and architecture checks     | Passed              |
| Architecture parity, Knip, duplication and naming checks | Passed              |
| OpenAPI lint                                             | Valid, two warnings |
| Disposable schema upgrade and migration                  | Passed              |
| Docker build and container smoke                         | Passed              |

The disposable Compose stack was removed after verification. Smoke coverage
included readiness, authentication lifecycle, self-service and the relocated
cleanup CLI. These results do not establish production TLS behavior or remote
security scanner status. Coverage refers to application source, not every
operational script. Historical records below retain their original scope.

## TypeScript development branch — compatibility policy and review standards

Local verification on December 13, 2026 at commit
[`8eae911`](https://github.com/Juliest88/mysql-node-express/commit/8eae911)
(`julie/greptile-configuration`):

| Check                                         | Result                                           |
| --------------------------------------------- | ------------------------------------------------ |
| Unit/API and tooling regression tests         | 247/247 passed                                   |
| Compatibility baseline tests (included above) | 9/9 passed                                       |
| Source line / branch / function coverage      | 100% / 100% / 100%                               |
| Architecture scanner                          | 65 source modules passed                         |
| Dependency Cruiser                            | 85 modules, 232 dependencies; no violations      |
| Architecture parity fixtures                  | 16/16 passed                                     |
| TypeScript, ESLint, Prettier, OpenAPI         | Passed                                           |
| Knip and naming conventions                   | Passed                                           |
| jscpd                                         | 0.15% duplicated lines; two existing test clones |
| Root npm audit                                | 0 reported vulnerabilities                       |

Commands executed:

```bash
make verify
make architecture-parity
make dead-code
make duplicates
make conventions
```

These are local results, not a claim about every commit, shell coverage or
production security. Real MySQL/Redis integration, image smoke tests and remote
security scanners were not rerun as part of this local verification. CI is
responsible for the broader suite; consult its exact commit results. Independent
code-owner review and branch-protection enforcement were not verified.

## Historical records

### JavaScript v2.0.0 — tooling maintenance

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

### Tooling changes (v2.0.0)

- Locked tooling installation via `npm ci --prefix tools`.
- Shared coverage thresholds, full source inventory, isolated report profiles and stale artifact cleanup.
- Eleven coverage regression tests, including CLI argument handling and missing source detection.
- CI reuses the quality run for coverage artifacts.
- API compatibility checks default to `v2.0.0`; select an older, distinct baseline when comparing against a moved tag.
- Node type declarations are aligned to major version 24 in both dependency trees; the tooling compiler remains at TypeScript 6.0.3. The application remains JavaScript.
- Dependabot checks both dependency trees and excludes incompatible major upgrades for these tools.

### Verification scope (v2.0.0)

The results above come from the supplied local test output, not a new run against archive commit `46541f704829a76134059c6e280fa23415a259bb`. The remote CI status, Docker build and extended analysis after the final coverage changes have not been independently verified here. Earlier extended analysis passed before the final coverage changes. The original release baseline had 116 unit/API tests and one MySQL integration test.

For a fresh verification, install both locked dependency trees and initialize a disposable MySQL and Redis stack, then run:

```bash
make setup
make tools-install
make verify-integration
make dead-code && make duplicates && make architecture-deep
make api-lint-full && make deprecated-static
```

See [GitHub Actions](https://github.com/Juliest88/mysql-node-express/actions) for remote verification of a specific commit.

## Reviewing scanner findings

- The OpenAPI default is Bearer authentication. Registration, login, refresh, logout,
  liveness, and readiness intentionally declare `security: []`. Refresh and logout
  authenticate the request using a refresh token in the JSON body. A check
  that requires a non-empty Bearer policy on every operation can still flag
  these intentional exceptions.
- Review SQL alerts at the callers: repositories bind values, user updates
  allowlist column names, and the migration runner loads versioned SQL files.
  Keep that review when adding a new query; parameter binding does not make
  arbitrary SQL text safe.
- Local environment files must remain untracked and Git-ignored. If a
  credential appears in Git history, check whether it was real and exposed
  and revoke or rotate it if applicable. Editing the current file does not
  remove historical values.
