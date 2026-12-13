# API design standards

Preserve the versioned REST contract and documented HTTP semantics. Validate
input at the route boundary, enforce authorization before protected operations,
translate domain and infrastructure failures through the established middleware,
and expose only allowlisted response fields.

Keep OpenAPI operations, schemas, security, errors and examples synchronized
with implemented behavior. Check local references and compatibility. Document
intentional breaking changes, migration steps, deprecation and replacement
policy; do not approve a breaking change in the same candidate revision.

Preserve stable status codes and response envelopes unless explicitly changing
the contract. Keep existing snake_case SQL/API fields where compatibility requires
them. Do not expose internal exceptions or credentials. Bound pagination and
request sizes, and retain the intended cache-control and rate-limit behavior.

Test public contracts with API tests, including invalid input, authorization,
response field exposure and dependency failures.

## Compatibility gate

Separate the comparison baseline from the waiver-policy authority. The CI helper
reads the PR base or previous push revision for comparison (default-branch tip
for a new branch), and reads waiver policy only from the appropriate trusted
default-branch revision. Invalid metadata or missing history must stop the check.
A missing waiver file at an existing policy commit means no approved waivers.
See [compatibility policy approvals](../README.md#compatibility-policy-approvals)
for the independent review requirement and policy-first workflow.

## Normalized request constraints

OpenAPI request schemas distinguish safe raw-input bounds from server-side
normalization. The descriptive extensions `x-normalized-length` (min/max after
normalization) and `x-max-utf8-bytes` (UTF-8 byte ceiling) are not standard
OpenAPI validation keywords. Generic clients may ignore them. Preserve the
runtime validator as the authority for normalized length, email syntax and
password equality; a raw character ceiling cannot replace a byte ceiling.
