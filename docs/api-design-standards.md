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
