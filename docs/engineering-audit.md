# Repository-wide engineering audit

**Second pass · 13 December 2026 · Juliest88/mysql-node-express · julie/greptile-configuration**

[Reviewed checkout af4c063](https://github.com/Juliest88/mysql-node-express/tree/af4c06379f4fbefcfa2ac7bb829e85040a3dad2d) · [First-pass main revision 49afaf8](https://github.com/Juliest88/mysql-node-express/tree/49afaf89ccfc37a0978a1d1f8a7d95912f010d5a)

## Decision and remediation order

**F-01 remains open; the proposed automatic isolation and fixed Docker paths were reverted by maintainer decision.** F-03, F-04, F-08 and F-17 are implemented and verified locally. Verify independent control of the API compatibility gate in parallel. No critical defect, production incident or successful authorization bypass was demonstrated. Keep the modular monolith and its existing transaction boundaries.

The two revisions diverge from `a41c13c`. GitHub comparison and local Git show only policy and documentation changes on each side. No executable change retires an earlier finding. This pass corrects the scope of F-09, expands F-05 and F-08, separates decisions from defects and adds F-17 through F-21. The findings describe the audited revision. The F-01 status below records an attempted remediation and its subsequent rollback. F-03, F-04, F-07, F-08 and F-17 through F-21 record subsequent local fixes with verification scope below. Other fixes remain proposals.

| Order | ID   | Severity            | Effort      | Evidence and action                                                     |
| ----- | ---- | ------------------- | ----------- | ----------------------------------------------------------------------- |
| P0    | F-01 | High                | M           | Open. Maintainer deferred additional safeguards; residual risk remains  |
| P0    | F-03 | High                | S           | Verified locally. Enforce separate production migration credentials     |
| P0    | F-02 | High if unprotected | S to verify | Active main ruleset verified; independent approval remains absent       |
| P1    | F-08 | Medium              | M           | Verified locally. Load migration settings from one database environment |
| P1    | F-04 | Medium              | S           | Verified locally. Reject invalid roles before admin updates             |
| P1    | F-09 | Medium              | M           | Contract merged in #93; temporary waivers removed in #97                |
| P1    | F-06 | Medium              | M           | Verified locally. Validate metadata before schema decisions             |
| P1    | F-05 | Medium              | L           | Verified locally. Schema postconditions and integration checks passed   |
| P1    | F-07 | Medium              | S           | Fixed locally. Pool saturation tested with fakes                        |
| P1    | F-17 | Medium              | S           | Verified locally. Suppress external 4xx messages and details            |
| P2    | F-21 | Low                 | S           | Verified locally. Sign with validated seconds                           |
| P2    | F-18 | Low                 | S           | Verified locally. Adapter and HTTP checks passed                        |
| P2    | F-19 | Low                 | S           | Verified locally. Reject invalid cleanup counts                         |
| P2    | F-20 | Low                 | S           | Verified locally. Preserve migration errors on release                  |
| P2    | F-10 | Decision            | S to decide | Decision: retain latest observable record; snapshot change deferred     |
| P2    | F-11 | Measured            | None now    | Measured locally; retain current implementation; load testing deferred  |
| P3    | F-12 | Low                 | S           | Verified locally. Align shared port names and checker                   |
| P3    | F-13 | Low                 | M           | Targeted adapter criteria met; explicit boundary fixtures retained      |
| P3    | F-14 | Low                 | M           | Pinned images and monitoring verified; update discovery pending         |

**Local follow-up for F-07, F-21, F-19, F-20 and F-18.** On Node 24.23.0, 115 selected tests passed across database, error middleware, configuration, auth adapters, cleanup, migration, migration configuration and Redis. The sandbox denied HTTP listeners (listen EPERM) in 13 Redis and API operations tests, including health recovery, liveness and coalescing. The passing selection excludes those tests. A subsequent unrestricted local make verify passed all 271 tests, including HTTP tests, with 100% application line, branch and function coverage. No live MySQL or Redis integration was run.

P0 precedes the next affected run or deployment. P1 belongs in the next correctness cycle, P2 in targeted reliability work and P3 in planned maintenance. S means a localized change plus fixtures, M spans several callers or environments, and L requires migration and restart testing across schema variants. Estimates exclude external approval time. Close each row only with its regression and acceptance evidence.

**Integration reliability follow-up (14 December 2026).** PR #96 merged at 35fc941 and serializes integration test files in both integration and combined coverage scripts. The new configuration regression failed before the fix and passed afterward. Three local parallel baseline runs did not reproduce the original failure; three serial runs passed 19/19 each, combined coverage passed 302/302 without skips, and application coverage remained 100%. This mitigates cross-file shared-state interference without changing intra-test database concurrency or resolving F-01 target safety.

## Verification and tool coverage

Reviewed AGENTS.md, all nine companion documents under docs/, the original report and the 186 tracked HEAD paths by risk. Source review followed request validation, authorization, services, SQL, sessions, readiness and shutdown through their callers. Operational review covered migrations, cleanup, load tooling, tests, dependency locks, images, monitoring, OpenAPI and workflows. Line numbers refer to the checkout. Historical figures in `docs/verification.md` remain tied to their original revisions.

- **Local checks.** Node 24.23.0 passed architecture (65 modules), conventions and OpenAPI preflight. The first sandbox run denied loopback listeners. With loopback available and Node filesystem writes disabled, 120 selected tests passed in 10 suites with zero failures or skips. Files under test/ were api-auth, api-users, api-operations, database, db-results, domain, auth.adapters, error.middleware, refresh-token, sql, user.repository, user, validation and redis. In-memory probes exercised F-03, F-04 and F-17 through F-21 without infrastructure. A follow-up check confirmed unchanged application and standards files at the same HEAD, both successful GitHub push runs, and fresh passes for architecture, conventions and API preflight. The 120-test result is from the earlier run on that same source.
- **GitHub MCP.** Checked both revisions’ push statuses and inspected the checkout’s [quality log](https://github.com/Juliest88/mysql-node-express/actions/runs/49143992165/job/151175254138). Validation, Knip and API lint parity passed. Dependency Cruiser reported 85 modules, 232 dependencies and zero violations. Architecture parity passed 16 tests. The quality run passed 247 tests with 100% application line, branch and function coverage. Integration passed 19 tests. Both explicit npm audits (production root and tools) reported zero vulnerabilities. Image smoke and the HIGH/CRITICAL Trivy gate passed. Coverage excludes operational scripts and shell policy.
- [Security logs](https://github.com/Juliest88/mysql-node-express/actions/runs/49143992252) show Semgrep ran 217 rules on 74 files with zero findings, Gitleaks reported no leaks and oasdiff passed. Semgrep mounts only src/, leaving operational scripts outside that scan. Static contract comparison cannot establish runtime parity. [PR 91](https://github.com/Juliest88/mysql-node-express/pull/91) returned no formal reviews or review threads. Effective rulesets and bypass permissions remain unknown.
- **Context7 MCP.** Resolved the upstream projects and checked current sources against locked dependencies. [express-validator](https://github.com/express-validator/express-validator/blob/master/src/context-items/standard-validation.ts) describes element-wise standard validation, consistent with installed 7.3.2 at `lib/context-items/standard-validation.js:16` and F-04. The versioned search returned no match. [mysql2](https://github.com/sidorares/node-mysql2/blob/master/lib/base/pool.js) confirms the plain queue error seen in 3.26.6. [node-redis](https://github.com/redis/node-redis/blob/master/packages/client/lib/client/index.ts) distinguishes offline rejection from a command queue cap. Context7 served current documentation for both drivers because exact 3.26.6 and 6.4.0 pages were unavailable.
- **Redis Development and Superpowers.** Applied redis-connections and verification-before-completion guidance. The shared client disables offline queuing, bounds commands and caps reconnect delay (`src/shared/infrastructure/redis.ts:24–51`). Startup retries stop, while recovery after connection intentionally continues. Final store failures map to 503 (`src/shared/middleware/rate-limit.ts:12–30`). The outage test in `integration/redis.test.ts:190–245` covers recovery. No measured queue pressure supports changing this design.
- **Unavailable reviews.** Consulted the Qodo review, CodeRabbit review and SonarQube issue-list skills. Qodo CLI 2.11.2 returned `not_logged_in` at identity preflight. CodeRabbit and Sonar CLIs were absent, no Sonar project properties were present and none of the three exposed a callable review MCP here. No findings or clean reports are attributed to them. No installation, login or external review submission was performed.
- **Limits.** No local full build, coverage regeneration, container scans, real integration runs, production grant inspection or benchmarks. CI results above come from job logs. The first pass’s local complexity scores and clean-tree statement are historical.

## Findings and required regressions

### F-01. Integration infrastructure safety

**P0 · High · Open; attempted remediation reverted.** The original commands loaded application settings. Each suite selected its own endpoints, the cleanup suite sometimes skipped, and the schema and smoke commands relied on partial checks. An unexpected target could receive account, migration, quota or cleanup writes. No incident was established.

**Maintainer decision (13 December 2026).** Restore the pre-existing integration workflow and standard Docker executable lookup. The automatic Compose provisioning, credential and port generation, and hard-coded macOS/Linux Docker installation paths added complexity and restricted supported installations beyond the intended review scope. Do not treat a static-analysis warning alone as justification for hard-coded paths. Keep integration runs on explicitly selected disposable local MySQL and Redis services; never use production credentials or data. Reassess the original target-safety finding separately and propose a minimal, portable safeguard with regression evidence before changing the workflow again.

**Maintainer follow-up (14 December 2026).** Additional integration target guards were considered and deferred to avoid complexity. Existing partial loopback/schema checks do not protect every test entry point. The requirement to use explicitly selected disposable services remains; this finding is not resolved.

**Historical implementation (reverted; not current behavior).** `scripts/integration-config.ts` validates the explicit opt-in, test mode, local Docker context, generated Compose project and both live loopback mappings. `scripts/run-integration.ts` isolates credentials, project volume, network and temporary key, and attempts scoped teardown on failure. No application or deployment migration policy changed.

| Entry                                                                                                             | Guarded work                                                                                                                            |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Make integration, verify-integration and coverage-integration, npm test:integration and test:coverage:integration | Shared runner provisions fresh services and checks both targets before migration and test execution                                     |
| integration/mysql.test.ts and integration/refresh-token.test.ts                                                   | Every pool, competing connection and application startup uses the validated configuration                                               |
| integration/cleanup-refresh-tokens.test.ts and integration/redis.test.ts                                          | Temporary table, Redis clients, quota keys and fault proxy use validated targets without silent skips                                   |
| .github/workflows/ci.yaml and scripts/check-schema-upgrade.ts                                                     | CI explicitly opts in. The checker requires CI and the shared guard before probing startup, seeding legacy accounts or running upgrades |
| Make image-smoke and scripts/smoke-container.ts                                                                   | Independent project, verified shared network, disposable registration, password and refresh changes, and container cleanup CLI          |

**Historical regression evidence (reverted implementation).** Before the fix, all six direct-entry refusal tests failed. Four suites reached trapped network calls. The regression suite in `test/integration-safety.test.ts` checks direct imports, unsafe settings including padded production, absent opt-in, malformed service mappings, partial startup cleanup, CI sequencing and coverage selection. The original fixed-port experiment encountered an occupied port, stopped before migration and removed only its new resources. Docker now allocates the loopback ports.

**Acceptance criteria of the reverted proposal (not current behavior).** Invalid caller settings make zero provisioning or application connection attempts. Invalid Docker mappings block all database and Redis clients and HTTP startup. Approved projects run every intended suite. The former operator instructions described cleanup after interruption. A trusted local Docker installation is required. A hard kill can leave project resources behind.

**Historical local verification of the reverted implementation, based on af4c063.** Node 24.23.0 and Docker 29.4.3 ran the checks below. GitHub Actions has not run this uncommitted change. The earlier audit tool limits describe the original review.

| Check                                                                               | Result                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make verify`                                                                       | 258 tests passed, zero skipped. Application line, branch and function coverage each reached 100%. npm audit reported zero vulnerabilities.                                                                                  |
| `make architecture-parity`, `make dead-code`, `make duplicates`, `make conventions` | All passed. 16 parity fixtures passed, no dependency violations, two existing clones (0.15%).                                                                                                                               |
| `CI=true INTEGRATION_DISPOSABLE=true make integration`                              | Schema upgrade and migration rerun succeeded. All 19 MySQL 8.4 and Redis 8 tests passed without skips.                                                                                                                      |
| `INTEGRATION_DISPOSABLE=true make coverage-integration`                             | 277 passed, zero skipped, 100% application lines, branches and functions. The explicit test environment exposed a dependency on ambient logger defaults. A regression now checks JSON output when the environment is unset. |
| Local image build and opted-in image smoke                                          | Passed readiness, auth, self-service and cleanup against a separate project. Compose reported removal of the disposable services, volumes and networks.                                                                     |

### F-02. Compatibility checks depend on independently protected candidate code

**GitHub verification (2026-12-13).** The public repository branch endpoint reports main protected=false, protection.enabled=false and no required check contexts. The repository rulesets listing returned an empty array. Detailed branch protection access was denied (403) by the connected integration, and the effective rules endpoint was unavailable. CODEOWNERS still names only the repository owner. GitHub Free supports protection for public repositories. Administrative configuration and independent reviewer eligibility remain open; no protection settings were modified.

**Follow-up (14 December 2026).** GitHub ruleset 29433079 (Protect main) is active for the default branch. It requires pull requests, resolved review threads, strict status checks (quality, static-security, api-compatibility, both CodeQL analyses and SonarCloud), and prevents deletion and non-fast-forward updates. No bypass actors are configured. The required independent approval count is zero and CODEOWNER review is not required. This improves branch enforcement but does not establish independent review. The single-maintainer decision to proceed without independent approval is not evidence of independent control.

**P0 · High · Mandatory governance verification · Branch rules verified; independent review remains open.**

**References.** `.github/workflows/security.yaml:30–56`, `.github/CODEOWNERS:1–5`, `scripts/api-compatibility-baseline.sh:65–84,86–101`, `README.md:556–568`, `docs/security-standards.md:23–30`.

**Evidence.** The workflow checks out candidate code and executes the baseline helper from that checkout. The helper produces the baseline and waiver files mounted read-only into oasdiff. It correctly separates comparison and policy revisions. CODEOWNERS names one account for the workflow, helper, waiver file and ownership file. Its opening comment calls for an independent maintainer.

**Root cause.** The check trusts its input producer. A read-only mount protects generated files inside the container while independent review or trusted execution must establish their provenance.

**Impact.** Assurance depends on who can change that producer and which protections actually apply. The audit did not establish a bypass or prove that GitHub protections were absent.

**Recommended solution.** Verify effective rulesets, reviewer eligibility, required checks, stale approval dismissal and bypass policy. Establish independent ownership across all four surfaces where missing. Consider a separately trusted workflow or producer revision. Preserve the existing baseline selection, default-branch waiver authority and policy-first process.

**Regression tests.** Exercise default and feature pushes, new branches, PRs to different targets, absent waivers, malformed metadata and missing history. Assert both output files against expected revisions. Verify candidate waivers cannot authorize the same change. Separately inspect effective review enforcement.

**Acceptance criteria.** Record evidence that an eligible independent reviewer must approve sensitive changes or that an independently controlled required workflow establishes equivalent provenance. Invalid metadata and missing required history fail closed. A candidate cannot grant itself a waiver. Workflow success alone cannot close this item.

### F-03. Production migration credentials and environment normalization

**P0 · High · Implemented and verified locally on the working tree based on `b109734`.**

**Root cause and fix.** The application trimmed NODE_ENV but the migration command, startup diagnostics and schema upgrade guard compared raw strings. A padded production value could select runtime credentials. The shared `readNodeEnv` in `src/config/index.ts` now uses the existing trimmed enum reader. Database configuration selects migration credentials only for migration callers. Production requires a distinct username after trimming, a nonblank password and the existing verified TLS settings. Valid password bytes are preserved. Development and test retain runtime fallback when neither migration credential is supplied.

**Related checks.** `src/server.ts` suppresses configuration messages for production and invalid modes without masking the original startup error. `scripts/check-schema-upgrade.ts` checks the validated environment and supplies one settings snapshot to startup configuration and both migration passes. Its CI, loopback and database-name checks remain in place. Broader integration target isolation remains open under F-01.

**Regression and acceptance evidence.** Before implementation, padded production exposed a configuration diagnostic and passed the schema guard. The subprocess test trapped network calls. Afterward, `test/lifecycle.test.ts` and `test/migration-config.test.ts` confirmed both production spellings redact startup details and reject schema upgrades before connection. Missing, partial, blank or identical migration credentials, missing runtime identity, invalid mode, missing or unreadable CA and invalid migration timeouts all failed with zero connection factory calls. Synthetic production options retained certificate and identity verification, disabled multiple statements and excluded pool settings.

### F-04. Scalar role validation

**P1 · Medium · Implemented and verified locally on the working tree based on `441d6bc`.**

**Cause and evidence.** Membership checks validated arrays element by element. Before the fix, the new admin PATCH regression sent an empty array and received 200 from the fixture-backed API. The real repository had a separate guard that would reject the invalid role late. No privilege escalation was demonstrated.

**Fix.** In `src/modules/users/middleware/validators/user-validator.middleware.ts`, the optional role chain requires a string and stops on failure before alias normalization or membership validation. Omitted roles remain valid. Both checks use the existing role error message. Authorization and the repository guard are unchanged.

**Regression results.** `test/api-users.test.ts` verifies the exact 400 validation envelope for empty, single-value, multiple-value and mixed arrays, objects, numbers, null, booleans and unrecognized strings. Neither the admin update service nor the repository update ran for these requests. Admin and Member pass unchanged, SuperUser becomes Member, and self-demotion remains forbidden. Shared gate results appear under F-17.

### F-05. Migration completion omits refresh-token and audit schema checks

**Local fix.** Migration-time postconditions validate auth_version, refresh-token and audit table definitions, indexes, engines, cascading foreign key and enforced used constraint before recording the relevant migration and on rerun. Historical SQL files and runtime probes are unchanged. All 280 local tests and the 100% application coverage gate passed. Disposable MySQL 8.4 and Redis 8 passed the existing schema-upgrade check, migration rerun and all 19 integration tests. An index metadata HAVING expression was corrected following real MySQL testing. The malformed schema cases were tested with fixtures; a dedicated live drift matrix remains unverified.

**P1 · Medium · Mandatory · Confirmed verification gap**

**References.** `src/shared/db/migrate.ts:106–118,198–210,362–384`, `src/shared/db/migrations/003-refresh-tokens.sql:1–17`, `src/shared/db/migrations/008-audit-events.sql:1–11`, `src/shared/db/index.ts:21–36,201–215`.

**Evidence.** Both DDL files use CREATE TABLE IF NOT EXISTS. The runner records successful statements and checks final user-table properties. Runtime readiness checks column availability and role metadata. Neither path establishes all session and audit table invariants.

The same gap extends to migration 002. `src/shared/db/migrate.ts:228–234,368–374` accepts any existing column named `auth_version`, while `002-auth-version.sql:1` specifies a non-null unsigned integer with default 1. A nullable legacy column can pass and later fail the credential row guard. Include wrong type, nullability and default in disposable upgrade tests. Check the definition before recording 002 and again on rerun.

**Root cause.** Migration history records file identity and execution. Existing tables can satisfy conditional creation without matching the intended structure.

**Impact.** Schema drift could prevent deletion cascades, degrade cleanup or weaken transactional audit guarantees while column probes still succeed. No deployed drift was observed.

**Recommended solution.** Add migration-time checks for column types, nullability, token primary key, family and expiration indexes, cascading user foreign key, required constraints and transactional engines. Validate relevant tables when their migrations apply, including restarts. Keep runtime probes lightweight and preserve historical SQL checksums.

**Regression tests.** Build disposable schemas with missing cascade, missing family index, incorrect hash type, incompatible audit engine and incomplete columns. Include valid fresh, upgraded and already-migrated schemas.

**Acceptance criteria.** Drift blocks successful migration completion with a safe actionable diagnostic. Valid upgrades and restarts succeed without rewriting applied migrations or increasing routine probe cost.

### F-06. Migration metadata is trusted through a double cast

**Local fix.** Migration metadata queries now use the existing readRows utility with explicit guards for advisory lock results, migration history, column and index metadata, and role-contraction checks. Four new regression tests cover malformed results and legitimate index representations, including integer strings and unrelated functional indexes. The local verification suite passed all 278 tests with 100% application line, branch and function coverage, architecture parity, naming, dead-code and duplication checks. Live MySQL integration remains unverified. F-05 schema postconditions remain open.

**P1 · Medium · Mandatory · Confirmed standards violation**

**References.** `src/shared/db/migrate.ts:91–96,131–136,171–187,268–286,341–359`, `src/modules/users/repositories/user.rows.ts:7–35`, `docs/engineering-standards.md:13–14`.

**Evidence.** The metadata helper returns `rows as unknown as T[]`. Callers select T without validating the collection and each row. Application repositories already use explicit guards.

**Root cause.** A generic assertion substitutes for a runtime contract at the driver boundary.

**Impact.** Unexpected driver shapes can cause misleading migration decisions or obscure failures in lock, history, index and column checks.

**Recommended solution.** Accept a focused row guard in the metadata reader. Validate collection and row shapes with the existing result utilities where compatible. Keep lock, history, role and index checks explicit.

**Regression tests.** Supply non-array results, malformed checksums and versions, invalid lock values, missing index properties, invalid role metadata and legitimate driver representations.

**Acceptance criteria.** Invalid metadata fails before dependent decisions or writes. Valid restart paths remain supported. The metadata reader contains no unchecked generic double cast.

### F-07. Pool queue exhaustion falls through to generic error handling

**Local fix.** The acquisition adapter maps only mysql2’s exact uncoded queue error to DB_UNAVAILABLE. Injected failures confirmed recovery on a later call and unchanged command errors. Middleware tests confirmed the sanitized 503. Live pool contention remains untested.

**P1 · Medium · Mandatory · Confirmed mapping gap by inspection**

**References.** `src/config/index.ts:248–257`, `src/shared/db/index.ts:43–64,106–115,186–197`, `src/shared/middleware/error.middleware.ts:53–62,72–78`, `test/database.test.ts:202,255–284`. Installed dependency evidence came from `node_modules/mysql2/lib/base/pool.js:114–117`.

**Evidence.** The configured queue is bounded. The inspected driver returns an ordinary Error with message “Queue limit reached.” and no mapped code. The adapter looks up driver codes and the HTTP layer defaults unknown failures to 500. Saturation was not reproduced against live MySQL.

**Root cause.** Acquisition error translation handles deadlines and recognized driver codes but lacks a classification for this capacity signal.

**Impact.** Expected overload can appear as HTTP 500 instead of 503, complicating monitoring and client handling.

**Recommended solution.** Normalize queue-capacity failures in the acquisition adapter. Use a stable driver identifier when available or isolate a narrowly tested compatibility mapping there. Keep unknown failures generic and never replay mutations.

**Regression tests.** Simulate the installed driver's failure and exhaust a small disposable pool under controlled contention. Check acquisition timeout, unknown failures, safe response bodies and subsequent recovery.

**Acceptance criteria.** Queue exhaustion returns sanitized 503, unknown errors remain 500, timeout codes remain intact and released capacity serves later requests without connection leaks.

## Configuration, contracts and workload decisions

### F-08. Migration configuration and secret isolation

**P1 · Medium · Implemented and verified locally with F-03.**

**Root cause and fix.** `scripts/migrate.ts` previously loaded the full application configuration from the process while accepting a different environment for credentials and timeouts. The migration runner now takes one environment, defaulting to the process, and uses `loadDatabaseConfig` with migration credentials. The separate prebuilt configuration input was removed. Migration jobs need the runtime username for comparison but can omit its password when dedicated credentials are supplied. JWT, rate-limit HMAC, Redis, metrics and HTTP settings are outside the migration configuration path. Server and ordinary database callers retain their existing requirements.

**Regression and acceptance evidence.** Before implementation, the injected database fixture failed on the ambient DB_HOST setting. The corrected runner reaches its injected connection factory with the supplied database and timeout, no application secrets, no runtime password and an invalid unrelated HTTP port. Tests also cover development fallback, local RSA settings, dedicated overrides and unchanged server requirements.

**Shared verification for F-03 and F-08.** Local checks on the working tree based on `b109734` used Node 24.23.0. No CI, Docker, Compose or integration orchestration changes were made.

| Check                                                   | Verified result                                                                                                                                                                                            |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `make verify`                                           | 255 passed, zero failed or skipped. Application line, branch and function coverage each reached 100%. npm audit reported zero vulnerabilities.                                                             |
| `make architecture-parity`                              | 16 fixtures passed. Dependency Cruiser found no violations across 85 modules and 232 dependencies.                                                                                                         |
| `make dead-code`, `make duplicates`, `make conventions` | Passed. Two existing clones, 25 lines (0.15%).                                                                                                                                                             |
| Disposable MySQL 8.4 and Redis 8                        | The real schema upgrade check and all 19 integration tests passed without skips. A separate migration rerun succeeded with dedicated credentials and without DB_PASSWORD, JWT, Redis URL or HMAC settings. |

The live run used a clean environment, a fresh Compose project, generated credentials and verified loopback mappings. Its containers, network and volume were removed. Production checks used synthetic settings and intercepted connections. Live production TLS, deployed account grants and remote CI were outside this verification.

### F-09. OpenAPI omits enforced request constraints

**Follow-up (14 December 2026).** The maintainer reports no existing consumers of the revised API. The candidate contract now represents accepted integer-string ages, username minimum length, password character ceilings and UTF-8 byte metadata, normalized username/email lengths, nonempty administrative updates, paired password fields and the cursor maximum. Standard OpenAPI cannot express all normalization or cross-field equality rules; descriptions and descriptive extensions retain that information. Runtime validators are unchanged. The pinned oasdiff comparison reports 13 intentional contract restrictions. Their exact exceptions are proposed independently in a policy-only PR; policy merged in #94; independent approval was not established. No compatibility gate is disabled.

**Local documentation fix.** Request descriptions now document the runtime username, normalized email, password byte limit, password confirmation, age string coercion, nonempty admin updates and cursor bounds. Regression tests exercise the descriptions and existing HTTP validation boundaries. All 274 tests passed locally with 100% application line, branch and function coverage, along with architecture parity, naming, dead-code and duplication checks. The CI-pinned oasdiff image reported no breaking changes against the previous revision without waivers. Formal schema tightening is deferred to the independent compatibility-policy process; no runtime validation or existing schema constraints changed.

**P1 · Medium · Mandatory contract alignment · Confirmed documentation drift**

**References.** `src/config/openapi.json:327–346,425–469,655–706`, `src/modules/users/middleware/validators/user-validator.middleware.ts:22–28,46–61,80–102,146–158`, `src/shared/middleware/field-rules.ts:6–10,15–33,37–60`.

**Evidence.**

| Field                      | Runtime behavior                                                 | Contract gap                                      |
| -------------------------- | ---------------------------------------------------------------- | ------------------------------------------------- |
| Username                   | Trimmed, 3–25 characters                                         | Write schemas omit length bounds                  |
| Email                      | Validated, normalized, maximum 254                               | Examined write schemas allow a generic string     |
| Password                   | At least 15 characters for new passwords, at most 72 UTF-8 bytes | Byte limit insufficiently described               |
| Pagination after           | Maximum 4,294,967,295                                            | Maximum missing                                   |
| Administrative update only | Empty object rejected                                            | Minimum property count missing                    |
| Password confirmation      | Required to match when changing the password                     | Conditional relationship insufficiently described |

The self-profile schema already has `minProperties: 1` at `src/config/openapi.json:982`. The earlier blanket statement about partial updates was too broad. The administrative schema also describes integer age while `ageRule` accepts integer strings and converts them. Preserve accepted inputs during documentation work. Include string ages and both update routes in the parity fixtures.

**Root cause.** Runtime validation rules and schema constraints evolve separately. Local preflight passing does not establish behavioral parity.

**Impact.** Generated clients can produce requests the server rejects. A character limit alone cannot communicate the byte limit for multibyte passwords.

**Recommended solution.** Align reusable constraints and document normalization, byte lengths and confirmation equality. Review compatibility before tightening schemas. Use the independently approved policy-first process where required.

**Regression tests.** Compare request fixtures against schemas and routes for minimum, maximum and out-of-range values, multibyte passwords, empty updates, mismatched confirmation and cursor overflow.

**Acceptance criteria.** Each listed rule is represented accurately in schema or explanatory text. Parity tests cover the boundaries. Preflight, lint and compatibility checks pass without self-approved exceptions.

### F-10. Update and response lookup occur in separate operations

**P2 · Decision recorded · Retain current response semantics; no immediate refactor.**

**References.** `src/modules/users/services/user.service.ts:99–125,127–135`, `src/modules/users/repositories/user.repository.ts:215–253`, `src/modules/users/controllers/user.controller.ts:77–100`.

**Evidence.** The service awaits a boolean update result and then calls byId. Any protected mutation transaction has finished before that lookup.

**Root cause.** The persistence contract returns success rather than the updated representation. The service needs another read to build the response.

**Impact.** A competing update may appear in the response. A deletion or read failure can return an error after the original write committed. Atomic audit persistence remains intact. The audit identified this interleaving by inspection.

**Recommended solution.** Define whether the response represents the mutation's result or the latest observable record. For the former, read the allowlisted record within the same transaction and return it after commit. For the latter, document the semantics and handle post-commit read failures explicitly.

**Regression tests.** Use controlled barriers for competing updates and deletion. Inject a read failure after a successful write. Verify audit durability and that no mutation is automatically replayed.

**Acceptance criteria.** The documented response semantics hold for both administrative and profile updates under each interleaving. Error handling preserves committed data and atomic audit records.

**Maintainer decision (14 December 2026).** Retain the existing update-then-read behavior for administrative and self-profile PATCH requests. The response represents the public record observed by the subsequent read, not a transaction snapshot of the original mutation. Concurrent updates can therefore appear in the response; a concurrent deletion can produce 404, and a read failure can produce an error after a committed update. Clients must not infer rollback merely from such a response. Administrative audit writes remain atomic with their mutation. OpenAPI does not explicitly guarantee a mutation snapshot. The stricter transactional read and repository contract change are deferred because no concrete client requirement or production incident has been established. This decision is based on source inspection, not a dedicated concurrent execution test; the original regression and acceptance criteria remain unverified. Revisit if callers require snapshot semantics or post-commit failures become a demonstrated operational issue.

### F-11. Login performs unbounded account-level expiration cleanup

**P2 · Measured locally · No immediate code change recommended; full-load acceptance remains open.**

**References.** `src/modules/auth/repositories/refresh-token.repository.ts:22–35`, `src/modules/auth/services/auth.service.ts:23–26`, `src/shared/db/migrations/003-refresh-tokens.sql:9–12`, `scripts/cleanup-refresh-tokens.ts:49–70`.

**Evidence.** Session issuance deletes all expired rows for the account before inserting the new session. An account and expiration index helps locate rows. The scheduled cleanup job limits batch size and count.

**Root cause.** Request-path maintenance has no row bound, so work depends on accumulated session history.

**Impact.** Large histories could increase login latency, write load and lock duration. The audit measured no slowdown.

**Recommended solution.** Benchmark representative histories first. If results justify a change, cap opportunistic cleanup or delegate routine deletion to the scheduled job. Keep expiry enforcement independent of physical deletion.

**Regression tests.** Compare zero, typical and large expired histories. Exercise concurrent cleanup and rotation. Check live sessions, consumed-token evidence and the original family deadline.

**Acceptance criteria.** Record comparable latency percentiles, errors, rows affected and lock behavior. Retain the current approach if measurements support it. Any change must keep authentication invariants intact and demonstrate bounded cleanup work.

**Follow-up measurement (14 December 2026; main 91a6227, unchanged refresh-token repository and schema).** A disposable MySQL 8.4 instance on the local Mac ran the existing account-scoped DELETE statement through mysql2 with a trusted server key. The fixture retained 100,000 expired rows for another account and ten unexpired rows for the measured account. Each scenario reseeded the measured account, discarded one warm-up, and timed ten sequential executions, including the client round trip, but not fixture insertion or login. EXPLAIN for the zero-expired-row scenario selected a range scan on ix_refresh_user_expiration. Every measured deletion affected exactly the seeded expired-row count; no errors occurred in the successful measurement run.

| Expired rows for the account | P50 (ms) | P95 (ms) |
| ---------------------------- | -------- | -------- |
| 0                            | 0.55     | 0.80     |
| 100                          | 2.19     | 3.43     |
| 1,000                        | 7.94     | 11.60    |
| 10,000                       | 66.10    | 128.39   |
| 50,000                       | 252.11   | 341.02   |

All ten unexpired rows and all 100,000 other-account rows remained. With ten samples, the nearest-rank P95 is the maximum observed sample, not a robust tail estimate. The first connection attempt failed because the trusted server public key was missing; the successful run used the copied key without relaxing authentication. No production data, full HTTP login latency, concurrent cleanup/rotation, lock waits, or representative production account-history distribution was measured.

**Decision.** Retain the existing account-scoped cleanup and indexes for now. The cost grows with expired rows per account, not simply total user count. Routine maintenance already has a bounded cleanup command. No new infrastructure or implementation change is justified by this local microbenchmark alone. Reopen performance work if observed account histories or login latency warrant concurrent end-to-end testing; do not claim the original full-load acceptance criteria have been met.

## Low-severity standards and maintenance findings

### F-12. Shared port filenames diverge from the required convention

**Local fix.** Shared auth metrics and password hasher ports now use the plural suffix. The limiter command port is separate from its options. Both architecture tools use the new paths. A naming regression failed before implementation and passed afterward. The local verification suite passed 272 tests, 100% application line, branch and function coverage, all 26 architecture parity fixtures, conventions, Knip and duplication checks.

**P3 · Low · Mandatory · Confirmed naming violation**

**References.** `AGENTS.md:23–26`, `docs/engineering-standards.md:8–10`, `src/shared/ports/auth-metrics.port.ts:1–6`, `src/shared/ports/password-hasher.port.ts:1–5`, `scripts/conventions.ts:5–16`.

**Evidence.** Both dependency contracts use singular .port.ts. The standard requires .ports.ts. The passing checker enforces general TypeScript filename syntax and constants-directory suffixes.

A separate instance of the same rule appears in `src/shared/middleware/rate-limit.types.ts:3–5`. RedisClient is the sendCommand dependency consumed by the limiter and `src/app.types.ts:13,36`, alongside ordinary options in the same types file. The underlying infrastructure client has a different lifecycle contract. Keep the limiter port narrow and local.

**Root cause.** The implemented convention checks do not cover the dependency-port suffix or inspect contract ownership.

**Impact.** Contributors receive conflicting signals from examples, automation and documented rules.

**Recommended solution.** Rename the two contracts to auth-metrics.ports.ts and password-hasher.ports.ts, update imports and extend the focused naming rule. Place the limiter command interface in rate-limit.ports.ts while retaining options in rate-limit.types.ts. Preserve descriptive utility exceptions.

**Regression tests.** Reject a singular dependency-port filename, accept plural ports and preserve supported types, constants and focused utility names.

**Acceptance criteria.** The shared contracts and limiter port follow the documented convention. A command-only fake still satisfies the limiter without connection or shutdown methods. The checker catches a reintroduced mismatch. TypeScript, naming and both architecture checks pass.

### F-13. Double casts bypass adapter and fixture checks

**Final targeted cleanup (14 December 2026).** Startup, Redis and domain tests now use complete typed configuration, database and repository fixtures. The domain DTO tests retain private-field leakage assertions with realistic public records. No production or operational double assertions remain. Intentional malformed inputs and partial framework/driver boundary fixtures remain outside the targeted acceptance criteria; no blanket assertion-free claim is made.

**Additional local cleanup.** Redis, database, lifecycle, domain, startup and quality test fixtures now use directly assignable contracts where possible. All 280 local tests and the 100% application coverage gate passed, together with architecture parity, dead-code, duplication and naming checks. No double assertions remain in src or scripts. Remaining test-only assertions include intentional invalid-input cases and partial external driver fixtures; no claim of complete fixture cleanup is made. No production code changed in this follow-up.

**Partial local fix.** The Redis factory and schema-upgrade startup configuration no longer need double assertions; their existing contracts compile directly. All four TypeScript configurations and the 272 local tests passed. Remaining fixture and adapter assertions are not closed by this change. No live dependency integration was run.

**P3 · Low · Mandatory type standard · Confirmed type-safety debt**

**References.** `src/shared/infrastructure/redis.ts:24–29,48–51,62–67`, `src/shared/infrastructure/redis.types.ts:6–25`, `scripts/check-schema-upgrade.ts:77`, `test/database.test.ts:56–61`, `test/config.test.ts:362`, `docs/engineering-standards.md:13–14`.

**Evidence.** The Redis factory and upgrade-check configuration each use a double assertion. A textual search across src, scripts, test and integration returned 118 matching lines, predominantly in tests. The count includes F-06 and does not represent 118 separate defects.

**Root cause.** Broad external types and partial fixture objects are forced into target interfaces without proving structural compatibility.

**Impact.** Driver or configuration changes can evade compiler checks. Test doubles may drift from production behavior.

**Recommended solution.** Prioritize typed Redis factory adaptation and inferred startup configuration. Narrow test dependencies and use realistic fixture builders. Keep malformed-input tests at explicit unknown boundaries. The cleanup sequence is recommended, while the prohibition on new unsafe casts remains mandatory.

**Regression tests.** Check factory compatibility at compile time, Redis connection, timeout and recovery behavior, startup with upgrade fixtures and intentional invalid inputs.

**Acceptance criteria.** The targeted production and operational adapters compile without double assertions. Updated fixtures preserve negative cases and fail compilation when required members drift. No type suppression or coverage exclusion is added.

### F-14. Supporting container images use mutable references

**Follow-up (14 December 2026).** Isolated monitoring startup passed for both pinned images, including Prometheus readiness, Grafana database health and provisioning of the API dashboard and Prometheus datasource. Registry manifest inspection confirmed Linux amd64 and arm64 availability for all four pinned references. Dependabot configuration covers both Compose directories; actual dependency discovery remains unverified. No existing local services were changed.

**Local fix.** The four existing local images are pinned by repository digest; monitoring retains its explicit image overrides. Dependabot has Docker entries for both Compose directories. Compose rendering verified all defaults and both monitoring overrides. All 280 local tests, the 100% application coverage gate and architecture, naming, duplication and dead-code checks passed. This change does not upgrade the installed images or change provisioning. Monitoring startup, remote digest portability and actual Dependabot update discovery remain to be verified; no full acceptance claim is made.

**P3 · Low · Recommended · Confirmed reproducibility risk**

**References.** `compose.yaml:3,22`, `monitoring/compose.yaml:4,16`, `Dockerfile:1,16`, `.github/dependabot.yml:33–41`.

**Evidence.** The application base and runtime images are digest-pinned. MySQL and Redis use mysql:8.4 and redis:8. Prometheus and Grafana default to latest.

**Root cause.** Supporting environments use moving tags without the same immutable default selection as the production build.

**Impact.** Identical revisions can use different dependency builds, complicating integration failures and changing monitoring behavior unexpectedly.

**Recommended solution.** Pin reviewed versions and digests for CI and monitoring defaults. Verify automated update coverage for each Compose file and keep deliberate upgrade testing possible.

**Regression tests.** Render Compose defaults and supported overrides. Check reference policy, run disposable schema upgrades and integration suites, then smoke-test monitoring startup and dashboards.

**Acceptance criteria.** Default images resolve reproducibly. A reviewed update path covers all four services. Integration and monitoring checks pass on the selected images.

## Additional findings from the second pass

### F-17. Protect client errors from diagnostic disclosure

**P1 · Medium · Implemented and verified locally on the working tree based on `441d6bc`.**

**Cause and evidence.** The middleware accepted an HTTP status as sufficient reason to return external messages and array details. Before implementation, two new regressions reproduced disclosure of a synthetic 422 message with nested private data and passthrough of private parser details. No actual disclosure incident was observed.

**Fix.** `src/shared/middleware/error.middleware.ts` preserves valid status codes and the error envelope. Unknown 4xx failures return `Request failed` without details. Malformed JSON and oversized bodies retain fixed public messages. Only recognized HttpException, DomainError and InfrastructureError instances supply application messages. Only client-side HttpException instances can supply details, still limited to 20 in order. The 5xx and 503 sanitization paths take precedence. Application callers must continue to construct these trusted errors using safe text.

**Regression results.** `test/error.middleware.test.ts` covers plain objects, a spoofed exception name, statusCode on an Error, inherited property names, private nested data, parser overrides, domain and database errors, 429, detail ordering and sanitized server failures. The F-04 route regression independently confirms legitimate validation details still reach clients.

**Local verification for F-04 and F-17**

| Check                                                   | Result                                                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `make verify`                                           | 258 tests passed, zero failed or skipped. Application line, branch and function coverage each reached 100%. npm audit reported zero vulnerabilities.                           |
| `make architecture-parity`                              | All 16 fixtures passed. Dependency Cruiser reported no violations across 85 modules and 233 dependencies.                                                                      |
| `make dead-code`, `make duplicates`, `make conventions` | Passed. Two existing clones, 25 lines (0.15%).                                                                                                                                 |
| Disposable MySQL 8.4 and Redis 8                        | All 19 integration tests passed without skips. The run used generated credentials and verified loopback mappings. Docker removed the temporary containers, volume and network. |

No coverage policy, integration orchestration or infrastructure files changed. These results are local. Remote CI has not run this working tree.

### F-18. Readiness accepts invalid dependency probe results

**Local fix.** MySQL now requires a single numeric ready marker equal to 1. Redis checks raw integer replies, positive TTL within the probe window and hits 1 then 2 per key. Fake-driver tests passed for invalid markers, connection release, stalled counters, malformed results, ACL failure and recovery, and startup rejection. The successful fixture retained 14 EVALSHA calls. Subsequent local HTTP tests passed; live dependencies remain unverified.

**P2 · Low · Reproduced with injected driver results.** `src/shared/db/index.ts:29–36,201–215` rejects an empty array but treats any other shape as successful. With the same fake connection, `[]` raised DB_SCHEMA_NOT_READY while `{}` and `[{ready: 0}]` resolved. This can incorrectly signal readiness if the adapter contract drifts. Normal SQL selects a literal 1. No live driver anomaly was observed. F-05 concerns actual schema coverage, while this check concerns decoding an existing signal.

**Redis evidence and cost.** `src/shared/infrastructure/redis.ts:58–83` checks for rejection and discards both increment results. With the installed rate-limit-redis 6.0.2 and a fake transport returning `[1, 5000]` for every increment, ready() resolved with PONG even though no second hit advanced. The existing success fixture at `test/redis.test.ts:59–100` uses that same constant reply. A fresh successful check recorded one PING, two SCRIPT loads and 14 EVALSHA calls across seven scopes. These are command counts, not network round trips or measured latency. `src/app.ts:72–95` shares in-flight work and caches completion for 250 ms. Keep that optimization and verify the existing replies without extra commands.

**Regression tests.** For each fresh Redis key, simulate counts 1 then 2 within the probe window, a stuck counter, malformed count, invalid expiration and rejected command. Check recovery after cache expiry and coalescing during concurrent requests. Extend `test/database.test.ts:88–124` with missing, malformed, zero, duplicate and valid marker rows. Exercise startup and `/health` with an invalid probe.

**Acceptance criteria.** Require exactly one valid MySQL marker and valid Redis counter progress with finite expiration for each scope. Preserve connection release and existing deadlines, refuse startup and return sanitized 503 on invalid results. Keep `/live` independent and the shared readiness cache intact.

### F-19. Cleanup can report success with an invalid deletion count

**Local fix.** Cleanup uses readCount and rejects counts above the batch size. Injected invalid results produced one query, one close, CLI status 1 and only a generic failure message. Zero, partial and capped full batches passed.

**P2 · Low · Reproduced with a fake database.** `scripts/cleanup-refresh-tokens.ts:58–73` casts the write result and adds an unchecked affectedRows value. Returning `{}` caused 20 calls, a NaN total and limitReached true. The CLI would serialize the total as null. The batch cap still works, but the job can repeat unnecessary writes and publish unusable metrics. This violates the runtime narrowing requirement in `docs/engineering-standards.md:12–14`.

**Regression tests.** Inject missing, negative, fractional and over-batch counts, then zero, partial and full batches. Count query and close calls. Verify the CLI failure exit and redaction.

**Acceptance criteria.** Reuse `readCount` from `src/shared/utils/database-results.ts` and check the batch ceiling. Reject the first invalid result, close once, issue no subsequent delete and emit no success report. Valid totals and limits stay unchanged.

### F-20. Lock release can mask the migration failure

**Local fix.** Injected work and release outcomes covered all four combinations through runMigrations. The primary error retained its identity on dual failure, with one release, one close and no replay. Secondary errors are discarded. Failed acquisition issued no release.

**P2 · Low · Reproduced dual failure.** In `src/shared/db/migrate.ts:131–143`, a rejected RELEASE_LOCK in finally replaces a pending work error. With successful acquisition, a failing history-table query and a failing release, the caller saw only the release error. This hides the cause of a failed upgrade. The outer connection cleanup already preserves the primary failure (`scripts/migrate.ts:175–213`).

**Regression tests.** Inject work-only, release-only, simultaneous and successful outcomes. Cover failed acquisition. Assert error identity, release count, connection disposal and safe diagnostics.

**Acceptance criteria.** Release once after acquisition, preserve the work error on dual failure, surface standalone release failures and keep secondary diagnostics sanitized. Never replay migration SQL as recovery.

### F-21. Startup accepts a JWT lifetime that the signer rejects

**Local fix.** Configuration now supplies numeric seconds. The installed signer and verifier accepted 100- and 101-character one-hour values, seconds, minutes and development days with the expected expiration intervals. Configuration tests retained zero, overflow and production limit rejection.

**P2 · Low · Reproduced configuration defect.** `src/config/index.ts:123–140,175–193` computes a safe duration in seconds but passes the original string to `src/modules/auth/infrastructure/auth.adapters.ts:78–88`. Context7 confirmed that [jsonwebtoken 9.0.3](https://github.com/auth0/node-jsonwebtoken/blob/v9.0.3/README.md) accepts numeric seconds or duration strings. The installed `jsonwebtoken/lib/timespan.js:3–13` delegates strings to `ms/index.js:50`, which rejects inputs longer than 100 characters.

**Impact and evidence.** In a synthetic production configuration, `1h` and the same value prefixed with 98 zeros both loaded, signed and verified. Prefixing 99 zeros passed configuration but signing threw an expiresIn error. This unlikely operator input can disable login after successful startup. Refresh calls sign after rotation (`src/modules/auth/services/refresh-token.service.ts:42–55`), so signing failure can also leave a consumed refresh token without a delivered replacement. Only the configuration and signer were exercised. This is a fail-fast gap under `docs/engineering-standards.md:10–14`.

**Regression tests.** Extend `test/config.test.ts:273–282,444–447` with the 100 and 101 character boundary and run the resulting options through the actual signer and verifier. Cover seconds, minutes, hours, development days, zero, overflow and production values above one hour.

**Acceptance criteria.** Pass validated numeric seconds to the signer or reject unsupported representations during configuration. Every accepted boundary fixture signs and verifies with the intended lifetime. Invalid settings fail before listening. Preserve production limits, issuer, audience and the rule against replaying rotation.

## Reassessed and closed observations

- **F-15 and F-16 leave the remediation backlog.** Rotation complexity in `src/modules/auth/repositories/refresh-token.repository.ts:77–170` reflects separate reuse revocation and exact-replacement recovery. No incorrect replay was established. Retain the account lock, family deadline and bounded recovery. CI jscpd measured two test clones, 25 lines across 108 files (0.15%). The overlap in `integration/refresh-token.test.ts:148–160,190–201,217–227` does not establish duplicated business policy. Neither warrants a standalone refactor.
- **Authorization.** The F-04 route guard now rejects role arrays before the update service. The repository guard remains in place. Refresh and logout use body tokens (`src/modules/auth/routes/auth.route.ts:35–39`), so empty Bearer requirements alone do not indicate missing authentication. Middleware checks credential version at request time and administrative writes recheck role under lock (`src/modules/auth/middleware/auth.middleware.ts:50–65`, `src/modules/users/repositories/user.repository.ts:73–95`). Whether to cancel already authorized in-flight requests after a credential change remains a policy decision.
- **Architecture and SQL.** `src/server.ts:177–200` and `src/composition.ts:15–37` assemble use cases through ports. The SQL builder registers statements, adapters bind values and user updates validate column names before construction (`src/shared/db/sql.ts`, `src/modules/users/repositories/user.repository.ts:42–60,215–231`). Reviewed migration files use a separate raw executor. The scoped scanner annotations alone do not establish injection. Preserve this separation and the existing type ownership.
- **Performance.** F-11 establishes variable work only. The expiry index and scheduled batch limits do not cap login deletion. For the comparison record fixture distribution, warm-up, concurrency, duration, throughput, p50/p95/p99, lock waits, affected rows and errors including 429s. Separate business requests from cached readiness. No benchmark or index change is justified by a complexity score alone.

## Release evidence for future fixes

Write regression tests before fixes. Use isolated fakes for refusal and error paths first. Run integration on explicitly selected disposable local MySQL and Redis for persistence and infrastructure changes; never use production data. Include legacy upgrades, interrupted migrations, contention, rotation reconciliation, cleanup and Redis outage recovery. Use barriers for competing writes. Retain contract lint, independent compatibility approval, policy fixtures, image smoke and security gates where affected.

Before pushing future implementation work run `make verify`, `make architecture-parity`, `make dead-code`, `make duplicates` and `make conventions`. Record the exact revision, environment, skipped checks and results separately from historical releases. The original audit changed documentation only. The reverted F-01 implementation and open finding are recorded separately above.
