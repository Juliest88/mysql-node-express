# Performance standards

Measure before optimizing. Record workload, environment, warm-up, concurrency,
throughput, latency percentiles and error rates where relevant; compare like
with like. Treat static complexity as a signal, not a benchmark.

Review unbounded loops, N+1 queries, redundant IO, unnecessary allocations,
blocking work on the event loop, missing pagination, connection pool pressure
and expensive queries. Validate index changes against representative query plans
and their write costs. Bound concurrency, timeouts, caches and retries according
to existing contracts and failure semantics.

Do not cache authorization or credential state in a way that weakens revocation.
Preserve rate limiting, password hashing strength and transaction integrity.
Retry only when safe and bounded; unknown mutation outcomes require explicit
reconciliation. Avoid speculative caching and parallelism without a measured need.

Load tests must use disposable infrastructure and controlled traffic. Report
measured improvements separately from hypotheses.

## Dependency readiness

Preserve the existing bounded dependency deadlines and shared in-flight readiness
checks. Readiness may exercise Redis quota scripts and MySQL schema checks; use
`/live` for process liveness, not as proof that dependencies are ready. Benchmark
readiness separately from business endpoints and account for rate-limit failures
when interpreting throughput and latency.

## Dependency operation metrics

The authenticated metrics endpoint exposes a duration histogram in seconds and
failure counters for MySQL connection acquisition and Redis commands sent via
the adapter's sendCommand path (including readiness scripts, excluding the
separate readiness ping). MySQL acquisition timeouts and successfully released
late connections are counted separately. Acquisition durations exclude SQL
execution and include attempts that fail. Redis command durations include
failed attempts, not the complete logical rate-limit operation. Labels are
limited to two fixed operation names and never include SQL or Redis arguments.
