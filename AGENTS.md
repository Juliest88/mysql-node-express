# Engineering rules

These rules apply to application code, tests, scripts and AI-assisted contributions.
Read the architecture decisions in docs/architecture.md before changing boundaries.

## Structure and naming

- Use lowercase kebab-case filenames with a role suffix where appropriate.
- Constants in a constants directory use `<subject>.constants.ts`. Configuration constants use config.constants.ts.
- Type-only contracts use `<subject>.types.ts`; dependency and use-case interfaces use `<subject>.ports.ts`.
- SQL adapters use `<subject>.repository.ts`; database row guards use `<subject>.rows.ts` beside the adapter.
- Services, controllers, DTOs and routes use their respective role suffixes.
- Shared utility files use `<subject>.utils.ts` for new general-purpose helpers. Keep existing focused modules such as sql.ts and database-results.ts descriptive; do not rename solely for decoration.
- Keep module-specific code inside its owning feature; shared code must have a genuine cross-feature purpose.
- Prefer explicit exports and type-only imports. Do not add barrels that conceal dependencies or create cycles.

## Code quality and design

- Follow single responsibility, dependency inversion and composition over inheritance. Prefer small functions with meaningful names and explicit contracts.
- Inject infrastructure through ports. Keep HTTP concerns in adapters and SQL in repositories. Preserve the composition root.
- Extract repeated business rules, limits, protocol identifiers and configuration defaults to named constants. Use UPPER_SNAKE_CASE for exported constant values; derive literal unions from closed value sets when useful.
- Avoid magic numbers and strings with business meaning; keep obvious local literals, SQL text and single-use descriptive error messages inline when extraction adds no value.
- Avoid speculative abstractions, generic repositories, unnecessary classes, unsafe casts and unbounded retries.
- Keep validation at trust boundaries, use parameterized SQL and preserve authorization, transaction and token lifecycle invariants.

## Verification

- Update tests and documentation with behavior changes. Add regression tests before fixing bugs.
- Run make verify, make architecture-parity, make dead-code, make duplicates and make conventions before pushing.
- Run integration tests against disposable MySQL and Redis for persistence or infrastructure changes. Never use production credentials or data.
- Keep coverage gates, security checks and dependency policies intact; never silence a finding merely to obtain a green build.
- Measure performance before claiming improvements. Keep commits focused and do not force-push shared history.
