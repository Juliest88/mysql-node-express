# Optional tooling (free local CLI / community editions)

Run `make tools-install` to resolve and save exact versions in the isolated tools package and create its own lockfile. Review `npm audit --prefix tools` and commit that lockfile if you adopt the tools. Normal API installation does not need these packages. No automatic latest downloads in CI.

- `make dead-code`: Knip (static analysis; review false positives).
- `make duplicates`: jscpd duplicate detection.
- `make architecture-deep`: dependency-cruiser import graph.
- `make api-lint-full`: Redocly full spec validation.
- `make api-html`: Redocly static API docs, generated under coverage/.
- `make deprecated-static`: ESLint Node deprecated API rules.
- `make types`: optional TypeScript checkJs diagnostics, advisory until types are annotated.
- `make api-breaking BASE_REF=origin/develop`: oasdiff (install separately; baseline must contain the OpenAPI JSON file).
- `make security`: npm audit + Semgrep + Gitleaks + Trivy filesystem (install local CLIs first).
- `make image-scan`: Trivy image scan after building the image.
- `make sbom`: npm built-in CycloneDX report.

Mutation testing (Stryker), Schemathesis, OWASP ZAP, OpenTelemetry and SonarQube are deliberately not configured in the default build: they need additional test-runner/target/collector infrastructure. See the main README for adoption guidance. No paid account is required for the default project.
