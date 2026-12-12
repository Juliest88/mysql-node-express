# Architecture decisions

- Composition root: `server.js` constructs adapters and injects dependencies. No service locator.
- HTTP: routes define authorization and validation, controllers translate HTTP, services execute use cases.
- Domain: `models/user.model.js` holds explicit role policy and public data shape. Constants own role values. DTOs map rows to public responses via an allowlist, independent of the SQL projection. No class hierarchy or generic repository without a use case.
- Sessions: the refresh token service issues opaque tokens; its repository stores only token hashes and rotates them inside a transaction. Reuse revokes the refresh session. A timed-out commit has an unknown outcome and must not be retried automatically.
- Persistence: repository owns SQL, database adapter owns pool and transactions. SQL names remain snake_case to preserve API compatibility.
- Operational tools: migration runner, metrics, benchmark and optional tools are independent from request handling.
- API versioning: `/api/v1` remains stable; security-driven authorization changes are documented in README. Mark retired operations with `deprecated: true`, an `x-replacement` policy, a removal plan and client communication. No current operation is arbitrarily marked deprecated.
- Architecture scanner uses the TypeScript compiler API to inspect JavaScript imports, exports and literal import/require calls. It enforces layer policies, forbidden packages and cycles. Dependency Cruiser provides a separate exploratory graph and complementary checks; it does not replace the project-specific gate.
