# Optional tooling (free local CLI / community editions)

Run `make tools-install` to install the exact dependencies recorded in `tools/package-lock.json` via `npm ci --prefix tools`. The validation gate requires the compiler and Redocly from this package. Review `npm audit --prefix tools` separately. Dependency updates are intentional changes to the manifest and lockfile, not part of routine installation.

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

Mutation testing (Stryker), Schemathesis, OWASP ZAP, OpenTelemetry and SonarQube are deliberately not configured in the default build: they need additional test-runner/target/collector infrastructure. See the main README for adoption guidance. No paid account is required for the default project.
