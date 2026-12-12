# Architecture decisions

- Composition root: `server.ts` constructs adapters and injects dependencies. No service locator.
- Application layer: `UserService` and `RefreshTokenService` are constructor-injected use cases. Controllers depend on their interfaces; the MySQL repositories implement the persistence ports. bcrypt and JWT are injected behind narrow contracts, not imported by the use cases.
- Type ownership: `models/user.types.ts` owns user data shapes. In `services/`, `*.types.ts` defines use-case data and `*.ports.ts` defines boundaries for callers and adapters. The HTTP controller contract lives alongside the controller and is shared by the router. Small implementation-only types stay local.
- HTTP: routes define authorization and validation, controllers translate HTTP, services execute use cases.
- Domain: `models/user.model.ts` holds explicit role policy and public data shape. Constants own role values. Frozen literal objects and unions represent closed values without emitting TypeScript enums; Node 24 can strip the types when running source directly. DTOs map rows to public responses via an allowlist, independent of the SQL projection. No class hierarchy or generic repository without a use case.
- Sessions: the refresh token service issues opaque tokens; its repository stores only token hashes and rotates them inside a transaction. Reuse revokes the refresh session. A timed-out commit has an unknown outcome and must not be retried automatically.
- Persistence: repository owns SQL, database adapter owns pool and transactions. SQL names remain snake_case to preserve API compatibility.
- Coverage tooling: `scripts/coverage-analysis.ts` parses LCOV and evaluates coverage independently of presentation. `scripts/coverage-html.ts` renders the report and remains the HTML CLI entry point.
- Operational tools: migration runner, metrics, benchmark and optional tools are independent from request handling.
- API versioning: `/api/v1` remains stable; security-driven authorization changes are documented in README. Mark retired operations with `deprecated: true`, an `x-replacement` policy, a removal plan and client communication. No current operation is arbitrarily marked deprecated.
- Architecture scanner uses the TypeScript compiler API to inspect JavaScript imports, exports and literal import/require calls. It enforces layer policies, forbidden packages and cycles. Dependency Cruiser provides a separate exploratory graph and complementary checks; it does not replace the project-specific gate.

- TypeScript: application modules are checked with strict NodeNext settings and compile to ESM for deployment. Node 24 runs the TypeScript test suite directly so coverage measures the original source. Tooling scripts have a separate type-check config. The integration suite has strict types; the unit and API fixture suite is verified by execution. SQL migrations and OpenAPI JSON are copied unchanged into the build.
