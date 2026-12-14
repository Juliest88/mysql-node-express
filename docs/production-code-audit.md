# Production code review

Snapshot `68d07d4` · 14 December 2026 · Review only

**Fix error translation first.** A local probe reproduced loss of the original exception. The next priority is a startup failure window identified by inspection. Neither finding establishes remote exploitability. The remaining proposals address readability or redundant work and can wait for changes in the owning module.

## Local remediation follow-up

The inventory and findings below preserve the pre-change baseline. Three local change groups address the review.

- **Reliability.** Both regressions failed before the fixes and passed afterward. Inherited keys now preserve error identity. Failed shutdown registration stops the listener before dependency cleanup. Normal graceful shutdown is unchanged.
- **Readability and type safety.** The updated ESLint/SonarJS scan reports 406 functions. Cognitive scores fell from 12 to 7 for loadRedisUrl and from 12 to 6 for sourceFrames. Their helpers score 5 and 4 respectively. No function exceeds 10 cognitive. The additional listener guard raises main's cyclomatic score from 12 to 13. SQL membership now narrows fragments by identity.
- **Metrics.** The finally block records settled operations once, including synchronous throws and promise rejections. HTTP histogram insertion now occurs only on a miss. On Node 24.23.0, a local comparison of 500,000 start/record pairs per round with 32 recurring labels and durations cycling from 0 to 999 ms yielded identical entries. Median elapsed time was 27.27 ms before and 20.07 ms after across 17 measured rounds after three warm-ups, alternating order. This isolated measurement does not estimate HTTP throughput.

## Scope and measurements

The [function inventory](production-functions.csv) covers 5,317 lines in 90 TypeScript files under `src/`. Each of the 404 implementations has a one-based line and column. Nested callbacks use contextual names, which can repeat. Empty rows indicate files with no implementation. The inventory is a static scan. The review below focuses on consequential paths and outliers. SQL migrations and OpenAPI are outside the function counts.

| Measure                              | Result                                                                     | Interpretation                                                                |
| ------------------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| ESLint classic cyclomatic complexity | 6 above 10, maximum 15                                                     | Includes default values and short-circuit expressions                         |
| SonarJS cognitive complexity         | 2 above 10, maximum 12                                                     | One overlaps the cyclomatic group                                             |
| Control nesting                      | Maximum 3                                                                  | Counts enclosing if, loops, switch and try within a function                  |
| TypeScript AST                       | 0 explicit any, 25 as assertions excluding as const, 6 non-null assertions | Counts include module scope. Each assertion needs a local justification       |
| Relative import cycles               | 0                                                                          | TypeScript import graph including type imports                                |
| Duplication and unused code          | 0 clones reported by jscpd, no Knip findings                               | Configured detection limits apply, including 8 lines and 70 tokens for clones |

ESLint and eslint-plugin-sonarjs 4.2.3 ran with reporting thresholds of zero in a temporary analysis setup. No project rules changed. Architecture checks, dependency-cruiser, TypeScript no-emit and OpenAPI preflight passed. No live infrastructure or performance benchmark was used. Performance statements below describe operations visible in source. Snippets are proposals.

## 1. Preserve unmapped database errors · medium impact, small change

[mapDatabaseError](../src/shared/db/database-errors.ts#L33) indexes an ordinary object with a string from an unknown exception.

```ts
const mapper = typeof code === 'string' ? MYSQL_ERROR_MAPPERS[code] : undefined;
```

An in-memory call with `{ code: 'UNKNOWN' }` returned the original object. Both `constructor` and `toString` produced a TypeError when the inherited function was spread as a tuple. These are unusual driver codes. The risk is misleading diagnostics when an unexpected error crosses the adapter.

```ts
const mapper =
  typeof code === 'string' && Object.hasOwn(MYSQL_ERROR_MAPPERS, code)
    ? MYSQL_ERROR_MAPPERS[code]
    : undefined;
```

Keep the existing return expression. This adds an ownership check only on the error path. Verify object identity for inherited names, unknown strings and absent codes. Verify that a known duplicate entry still maps to the same conflict with the original cause.

## 2. Close the listener if startup fails after binding · medium impact, low likelihood, small change

[main](../src/server.ts#L38) currently limits the server variable to the try block.

```ts
const server = await startHttpServer(app, config.port);
logger.info(`Server running on port ${config.port}`);
registerShutdown({ server, database, redis });
```

If registration throws synchronously, the catch closes dependencies while the listener can remain active. This follows from control flow. It was not reproduced with a live socket. Track ownership until registration succeeds.

```ts
let server: Server | undefined;
// Inside the existing try
server = await startHttpServer(app, config.port);
// At the beginning of the existing catch
server?.close();
```

This minimal change stops new accepts. It does not wait for active requests. If draining is required, reuse the shutdown deadline and ensure cleanup failures cannot skip dependency cleanup or replace the startup exception. Exercise an injected throwing registrar, check that the captured listener stops accepting connections and dependencies close once, then verify the normal shutdown path. No per-request work is added.

## 3. Separate endpoint validation from Redis mode selection · small change

[loadRedisUrl](../src/config/config.network.ts#L55) scores 13 cyclomatic and 12 cognitive. It selects memory or Redis, enforces URL presence, then parses and enforces protocol, host, TLS and password requirements.

```ts
const url = parseUrl(value, 'REDIS_URL must be a valid Redis URL');
// Protocol, hostname and production checks
return value;
```

Keep the early returns and missing-value diagnostic in the caller. Move the contiguous parse and three checks into a private function with signature `validateRedisEndpoint(value: string, production: boolean): void`.

```ts
validateRedisEndpoint(value, production);
return value;
```

The separation makes deployment policy and syntax independently readable. Parse once and return the original string. Preserve default mode selection, rejection of memory in production, conflicting options, invalid hosts, plaintext production URLs and missing credentials. Expect the same startup work.

## 4. Isolate stack frame filtering · small change

[sourceFrames](../src/shared/utils/error-diagnostics.utils.ts#L48) scores 9 cyclomatic and 12 cognitive. The loop currently parses locations, asserts `match[1]!`, checks source roots, filters filenames and enforces a frame limit. Keep multiline header removal and the limit in the caller. Replace the parsing portion with a local helper.

```ts
function sourceFrame(line: string): string | undefined {
  const match = STACK_LOCATION.exec(line);
  if (!match) return undefined;
  const [, location, row, col] = match;
  if (!location) return undefined;
  const root = location.startsWith(SOURCE_URL.href) ? SOURCE_URL.href : SOURCE_PATH;
  if (!location.startsWith(root)) return undefined;
  const file = location.slice(root.length);
  return SOURCE_FILE.test(file) ? `src/${file}:${row}:${col}` : undefined;
}
```

Use `const frame = sourceFrame(line)` and append only defined frames. Preserve early exit at MAX_STACK_FRAMES. Check file URLs, absolute paths, dependencies, malformed frames and forged frames in multiline messages. Splitting the stack still allocates all lines. This is a readability change with no claimed allocation saving.

## 5. Narrow trusted SQL fragments by identity · small change

[sql](../src/shared/db/sql.ts#L13) currently repeats `statements.has(part as SqlStatement)` and `const fragment = part as SqlStatement`. The exported assertion also casts before checking membership. Keep the private identity registry and use a single predicate.

```ts
const statements = new WeakSet<object>();

function isStatement(value: unknown): value is SqlStatement {
  return typeof value === 'object' && value !== null && statements.has(value);
}
```

Use the predicate in assertStatement and the interpolation branch, then read part.text and part.values directly. This widens the registry's write type, so the frozen statement constructor must remain its only writer. Keep the brand assertion there. Verify that structural copies fail, genuine fragments preserve binding order and buffers and dates remain parameters. Primitive values skip the membership lookup. No SQL or database round trips change.

## 6. Simplify metrics recording · low impact, small changes

[observe](../src/shared/utils/dependency-metrics.utils.ts#L26) calls record in the catch and again on the success path. Give settlement one recording point.

```ts
try {
  return await work();
} catch (error) {
  entry.failures++;
  throw error;
} finally {
  record();
}
```

Keep await so timing includes asynchronous work. Verify one observation per success, synchronous throw and rejected promise, preserving error identity. Bucket work stays constant.

[HTTP record](../src/shared/middleware/observability.ts#L84) uses `counts.get(labels) ?? ...` then always calls `counts.set(labels, entry)`. Existing entries are already mutated by reference. Move insertion into the miss branch before updating counters.

```ts
let entry = counts.get(labels);
if (!entry) {
  entry = { count: 0, sum: 0, buckets: BUCKETS.map((limit) => ({ limit, count: 0 })) };
  counts.set(labels, entry);
}
```

This removes one Map write per hit. Allocation already occurs only on misses. Verify cumulative buckets, counts, duration sum and in-flight balance for repeated and independent labels. Defer if the extra branch adds more maintenance cost than the saved write warrants.

## Decisions to retain

| Area                           | Evidence and recommendation                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User writes                    | [Service](../src/modules/users/services/user.service.ts#L112) reads after update. [Repository](../src/modules/users/repositories/user.repository.ts#L70) protects administrator invariants. Keep the latest observable record decision in [F-10](engineering-audit.md) and lock order. A transaction snapshot changes the response contract and lock duration. |
| Refresh tokens                 | [Issue and rotation](../src/modules/auth/repositories/refresh-token.repository.ts#L22) perform different work. Retain F-11's measured cleanup decision. Revisit only with tail latency and lock data. Keep rotation recovery tied to the exact replacement to avoid replaying a committed operation.                                                           |
| User input and pagination      | [Validators](../src/modules/users/middleware/validators/user-validator.middleware.ts#L115) guard role types before normalization. [Controller](../src/modules/users/controllers/user.controller.ts#L51) indexes the last full-page item under the positive limit and extra-row guarantees. Keep these local constraints visible.                               |
| Authentication and HTTP errors | [Auth adapters](../src/modules/auth/infrastructure/auth.adapters.ts) own password encoding compatibility. [Error middleware](../src/shared/middleware/error.middleware.ts#L68) separates status and message trust. Keep the explicit message checks despite resolveClientMessage scoring 11/5.                                                                 |
| Redis readiness                | [ready](../src/shared/infrastructure/redis.ts#L80) checks two successive counter results per scope. A ping alone would lose that coverage. Measure uncached probes separately before reducing work.                                                                                                                                                            |
| Row guards                     | publicRow at 14/2 and isIndexRow at 15/4 express flat shape checks. Keep field-level narrowing and explicit nullability. Splitting by field count would obscure the accepted database shape.                                                                                                                                                                   |
| Composition                    | createApp at 11/3 and main at 12/2 are shallow composition points. Keep dependency injection and middleware order explicit. Address listener ownership independently of complexity.                                                                                                                                                                            |

Scores in the final table are cyclomatic/cognitive. No new repository layer, metrics class or generic validator is justified by these results. Implement the two reliability fixes separately with failing regression cases first. For optional changes, use the existing coverage and architecture gates and compare public behavior before merging.
