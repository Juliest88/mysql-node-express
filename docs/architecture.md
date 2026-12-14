# Architecture decisions

- Composition root: `server.ts` loads configuration, creates the database and Redis clients, and coordinates startup. The `src/bootstrap/` modules construct adapters, build the HTTP application, listen and manage shutdown; `composition.ts` creates the use cases and injects them into the HTTP adapter. Application layers may not import bootstrap internals. No service locator.
- Application layer: `UserService`, `AuthService`, and `RefreshTokenService` are constructor-injected use cases. Controllers depend on their interfaces; the MySQL repositories implement the persistence ports. bcrypt and JWT are injected behind narrow contracts, not imported by the use cases.
- Type ownership: Each feature owns its data and contracts under `src/modules/`. The users model owns user record shapes; auth owns login results and credential-reader contracts. Colocate shared `*.types.ts` and `*.ports.ts` with the owning layer. Keep implementation-only types local and unexported. Cross-feature password and auth-metrics contracts live in `src/shared/ports/` and are imported as types. Infrastructure shared by both features lives under `src/shared/`.
- HTTP: `app.ts` assembles Express middleware in order. `src/http/` mounts probes, constructs rate limiters and wires user/auth routes. The HTTP assembly layer depends on controllers, routes, middleware, constants and utilities, with type-only access to application contracts; feature and persistence layers do not import it. Routes define authorization and validation, controllers translate HTTP, services execute use cases.
- Shared HTTP modules: `src/shared/middleware/index.ts` exposes explicit named runtime exports. The `observability/` and `rate-limit/` submodules retain their own entry points and colocated implementation files. Import type contracts directly from their owning types or ports files. Observability separates middleware, metric state and Prometheus rendering, with one process-level event-loop sampler. Rate limiting retains its Redis store behavior and failure policy.
- Domain: `modules/users/models/user.model.ts` holds explicit role policy and public data shape. Constants own role values. Frozen literal objects and unions represent closed values without emitting TypeScript enums; Node 24 can strip the types when running source directly. DTOs map rows to public responses via an allowlist, independent of the SQL projection. No class hierarchy or generic repository without a use case.
- Sessions: AuthService owns login, refresh and logout. The refresh-token service issues opaque tokens; its repository stores only token hashes and rotates them inside a transaction. Reuse revokes the refresh session. A timed-out commit has an unknown outcome and must not be retried automatically.
- Persistence: repository owns SQL, database adapter owns pool and transactions. The adapter emits `InfrastructureError` for known dependency failures; the HTTP middleware maps domain and infrastructure codes separately. The user repository can translate a database uniqueness conflict to a domain conflict. SQL names remain snake_case to preserve API compatibility.
- Coverage tooling: `scripts/coverage/coverage-analysis.ts` parses LCOV and evaluates coverage independently of presentation. `scripts/coverage/coverage-html.ts` renders the report and remains the HTML CLI entry point.
- Operational tools: the migration runner, benchmark and optional tooling entry points are independent from request handling. Scripts are grouped under `scripts/api/`, `architecture/`, `coverage/`, `database/`, `deployment/`, `monitoring/` and `performance/`; local setup stays at `scripts/setup.ts`. Make and npm commands remain stable. The production build includes the database migration and cleanup CLIs under `dist/scripts/database/`. See [tooling layout](../tools/README.md#script-layout).
- API versioning: `/api/v1` remains stable; security-driven authorization changes are documented in README. Mark retired operations with `deprecated: true`, an `x-replacement` policy, a removal plan and client communication. No current operation is arbitrarily marked deprecated.
- The TypeScript-based architecture scanner and Dependency Cruiser both run in CI. Dependency Cruiser checks layers, forbidden packages, module resolution, and runtime cycles. Both scanners consume the same layer policy, type exceptions and forbidden package lists from `scripts/architecture/architecture.policy.ts`; their enforcement engines remain separate. The parity fixtures keep both tools honest about type imports and report gaps separately. The existing scanner remains required: Dependency Cruiser does not reliably distinguish inline type specifiers from declarations, flag computed imports or absolute specifiers, or flag every import-free file in an unknown layer.

- TypeScript: application modules are checked with strict NodeNext settings and compile to ESM for deployment. Node 24 runs the TypeScript test suite directly so coverage measures the original source. Tooling scripts have a separate type-check config. Application, tooling, unit/API tests and integration tests are type-checked with separate TypeScript configurations; tests also verify runtime behavior. SQL migrations and OpenAPI JSON are copied unchanged into the build.

### User persistence boundaries

`user.repository.ts` owns user queries and mutation orchestration.
`admin-guard.repository.ts` checks administrator invariants inside the
mutation transaction, preserving lock order. `user-audit.repository.ts`
records audit events using the same transaction query as the mutation.
`user.repository.ports.ts` owns the shared database contract. The refresh-token
repository keeps ambiguous-commit reconciliation separate from rotation;
it does not automatically replay a timed-out transaction.

### SQL construction boundary

Application database ports accept only `SqlStatement` values produced by the internal
`sql` tagged template and validated at runtime. Values are bound through MySQL
prepared statements; trusted fragments are immutable and registered in a private
WeakSet. Identifiers must satisfy the builder's lexical restriction and the
repository's business allowlist. This is an internal guardrail, not a sandbox for
malicious application code or a substitute for authorization.

The migration runner is an operational entry point; server-side code may not
import it. Migration metadata uses prepared statements, while reviewed SQL files
use a private raw executor. File checksums detect changes to applied migrations;
new files must still be reviewed and deployment artifacts must be protected.
Production migration credentials must remain separate from the runtime account.
Database grants must be provisioned and verified separately.

Four rule-specific Semgrep annotations document the two validated application
adapter calls, the prepared migration metadata executor, and the trusted migration
file executor. No scanner rule or source file is excluded globally.

### CI compatibility boundary

`.github/workflows/security.yaml` provides event metadata and full Git history to
`scripts/api/api-compatibility-baseline.sh`. The helper validates the metadata and
commit references, selects the comparison baseline independently of the
default-branch waiver policy, and writes the two inputs consumed by oasdiff.
`test/api-compatibility-baseline.test.ts` exercises the actual script against
temporary Git repositories. The helper and workflow both require independent
code-owner review; see [policy approvals](../README.md#compatibility-policy-approvals).
The read-only container mount protects the inputs from container writes, not
from an untrusted producer.

### User update responses

Administrative and self-profile PATCH requests return the public user observed
by a separate read after the update. Administrative audit records commit
atomically with the mutation. The response may include a concurrent update.
A concurrent deletion can produce 404, and the read can fail after commit.
Clients cannot infer rollback from those errors and should check current state
before retrying. This keeps response lookup outside the write transaction.

### Refresh token cleanup

During login, before issuing a refresh token, the repository deletes expired
tokens for that account using the user and expiration index. Token rotation
does not perform this account-wide cleanup; expired tokens otherwise remain
until login cleanup or maintenance. Work scales with the account's expired
history. The separate maintenance command processes bounded batches.
Its batch limit does not apply during login. See the [measurement and criteria
for revisiting this decision](technical-debt.md#p2-deferred-workload-and-consistency-checks).
