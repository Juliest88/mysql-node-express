# Verification record

## Published JavaScript v2.0.0 baseline

Source archive: `mysql-node-express-main(2).zip`, commit `796c138b7b6befb93703981f2d493047cf3af1b3`.

The previously reported release verification on December 10, 2026 recorded 116 unit/API tests, one MySQL integration test and 100% recorded application line, branch and function coverage. These are baseline results, not a new full-suite measurement of this revision.

## JavaScript tooling maintenance revision

- The application source, OpenAPI contract, SQL migrations and dependency lockfiles are unchanged.
- A locked tools installation replaces dependency resolution in the normal setup workflow.
- The native coverage gate and HTML report share thresholds. The gate also rejects source files absent from the LCOV trace.
- CI reuses the quality run for coverage artifacts instead of running a separate coverage suite.
- Five regression tests cover the report policy, source inventory, native failure propagation and full-suite restrictions.
- API compatibility defaults to the published `v2.0.0` baseline. Dependabot also covers the tools package.

Local verification in Node.js 22.16.0: 61 dependency-free tests passed; syntax and local OpenAPI checks passed. A real native test-runner fixture passed with complete coverage and failed as expected when an unloaded source module was introduced. The production runtime remains Node.js 24 LTS.

Not verified here: dependency installation, full Node.js 24 suite, ESLint, Prettier, dependency audits, optional tool execution, real MySQL integration, Docker and GitHub Actions. The npm registry is unreachable (DNS error) and Docker is unavailable. The existing dependency lockfiles were deliberately preserved. Node type declarations still target version 26; align both manifests and regenerate their lockfiles on a network-enabled machine before full validation:

```bash
npm install --save-dev @types/node@24
npm install --prefix tools --save-exact @types/node@24
make fix
make validate
make quality
make db-up db-key migrate
make integration
make types
```

Review dependency changes and run the full checks before merging or releasing. The published v2.0.0 tag is not changed by this maintenance revision.
