# Quality tooling (locked local CLI dependencies)

Run `make tools-install` to install the exact dependencies recorded in `tools/package-lock.json` via `npm ci --prefix tools`. The validation gate requires the compiler and Redocly from this package. Review `npm audit --prefix tools` separately. CI installs the locked tooling dependencies with `--ignore-scripts`. Dependency updates are intentional changes to the manifest and lockfile, not part of routine installation.

- `make dead-code`: Knip (static analysis; review false positives). The two tooling fixture files launch binaries from the separate locked tools install; only the root-level `unlisted` reports on those files are excluded.
- `make duplicates`: jscpd duplicate detection.
- `make architecture-deep`: Dependency Cruiser import graph and layer rules.
- `make architecture-parity`: run Dependency Cruiser on the application and compare both scanners on focused fixtures.
- `make api-lint-full`: alias for `make api-lint`: local preflight, then Redocly.
- `make api-lint-parity`: regression fixtures for the local preflight and Redocly rules. Preflight rejects external or malformed references before Redocly can read their targets. Redocly owns operation metadata, deprecation, authentication responses, path parameters, and request bodies. The preflight still rejects empty paths and broken reference chains.
- `make api-html`: Redocly static API docs, generated under coverage/.
- `make deprecated-static`: ESLint Node deprecated API rules.
- `make types`: TypeScript diagnostics (no emit); also run in CI.
- `make api-breaking BASE_REF=v2.0.0`: oasdiff (install separately; baseline must contain the OpenAPI JSON file).
- `make security`: npm audit + Semgrep + Gitleaks + Trivy filesystem (install local CLIs first).
- `make image-scan`: Trivy image scan after building the image.
- `make sbom`: npm built-in CycloneDX report.

The local quality toolchain does not require a paid account. Mutation testing (Stryker), Schemathesis, OWASP ZAP and OpenTelemetry are not installed by default. Hosted PR review and analysis services (including Greptile, CodeRabbit and SonarQube Cloud) are separate from the locked local tooling and may depend on repository settings. See [engineering review standards](../README.md#engineering-review-standards).

The local `make api-breaking` command compares against the explicitly selected
baseline without CI waivers. The Security workflow instead runs
`scripts/api/api-compatibility-baseline.sh` and supplies separately selected trusted
policy to oasdiff. Its regression tests run as part of `make test`.
See [verification records](../docs/verification.md) for dated results.

## Script layout

The two architecture scanners share `scripts/architecture/architecture.policy.ts` while retaining independent enforcement engines.

The root Make and npm commands remain the supported tooling entry points.
Source scripts are grouped by responsibility:

| Directory               | Entry points and purpose                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/api/`          | `api-preflight.ts`, `api-breaking.sh`, `api-compatibility-baseline.sh`: OpenAPI checks                                                |
| `scripts/architecture/` | `architecture.ts`, `conventions.ts`: dependency and naming rules                                                                      |
| `scripts/coverage/`     | `coverage.ts`, `coverage-html.ts`: coverage execution and reporting; colocated analysis, policy and types                             |
| `scripts/database/`     | `migrate.ts`, `check-schema-upgrade.ts`, `cleanup-refresh-tokens.ts`, `explain.ts`: database operations                               |
| `scripts/deployment/`   | `copy-runtime-assets.ts`, `smoke-container.ts`: build assets and disposable image checks                                              |
| `scripts/monitoring/`   | `monitoring-setup.ts`: monitoring provisioning                                                                                        |
| `scripts/performance/`  | `benchmark.ts`: local HTTP benchmark                                                                                                  |
| `scripts/utils/`        | Shared tooling helpers; `compareLexical` preserves default UTF-16 ordering across host locales for paths, references and diagnostics. |
| `scripts/setup.ts`      | Local environment initialization                                                                                                      |

Runtime database CLIs compile to `dist/scripts/database/`. Other tooling
runs from TypeScript source or shell scripts. Keep recursive tooling
discovery, Docker build inputs, workflow references and CODEOWNERS aligned
when relocating scripts.
