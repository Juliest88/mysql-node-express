# Technical debt

Open risks and deferred decisions as of 14 December 2026. IDs refer to the [archived engineering audit](https://github.com/Juliest88/mysql-node-express/blob/95615502bc6259589a2855c29c6e2911c70fa106/docs/engineering-audit.md).

## P0 · Integration target safety (F-01)

Integration tests and coverage, schema upgrades and image smoke checks can write to MySQL or Redis. Target checks vary by entry point. Loopback alone cannot establish that a service is disposable. Use explicitly selected disposable services only. Never supply production credentials or data.

The maintainer reverted automatic Compose provisioning and fixed Docker paths and deferred additional guards. Revisit with a portable check that rejects unsafe targets before any connection or server startup. Cover direct test execution, Make and npm commands, CI and operational scripts. Demonstrate zero connection attempts on rejection and successful runs on explicitly provisioned disposable CI services.

## P0 · Independent compatibility review (F-02)

The last review of GitHub ruleset 29433079 found required checks but zero required approvals and no mandatory code-owner review. Candidate code produces the compatibility inputs. A change to that code can influence its own check.

Recheck the [CI trust boundary](architecture.md#ci-compatibility-boundary) when an independent reviewer becomes available or input generation moves to a trusted revision. Verify effective rules, reviewer eligibility, stale approvals and bypasses. Demonstrate that a candidate cannot unilaterally change the comparison policy.

The container scan reads `.trivyignore.yaml` from the PR checkout, unlike API compatibility waivers read from the trusted baseline. A PR can therefore suppress its own finding. This is an accepted sole-maintainer risk, not independent approval. Move waiver evaluation to a trusted revision and enforce independent review when available.

## P2 deferred workload and consistency checks

- **F-10.** Keep the [PATCH response contract](architecture.md#user-update-responses). Reconsider a transactional snapshot if callers require it or post-commit failures cause incidents. Concurrent behavior was assessed by inspection. Test competing updates, deletion and read failure for both update paths before changing the contract. Verify durable audit records and no automatic replay.
- **F-11.** Keep [account-scoped cleanup](architecture.md#refresh-token-cleanup). On disposable MySQL 8.4 at `91a6227`, median DELETE time rose from 0.55 ms for zero expired rows to 66.10 ms for 10,000. Ten sequential samples per case excluded login and concurrency. If account histories grow or login latency degrades, measure end-to-end tail latency, affected rows and lock waits under concurrent login, rotation and cleanup before changing batching or indexes.

## P3 · Rate limiting at the API gateway

Standalone deployments enforce limits in the application, with Redis sharing counters across instances. Consider moving shared limits to an independent API gateway when multiple services need a common quota policy. Before removing an application limit, verify that all relevant traffic passes through the gateway and that client identification, quotas and HTTP 429 responses remain consistent. Keep limits that depend on application context, such as the authenticated user ID, where that context is available. Maintain upstream DDoS protection separately.

## P3 · Container image update discovery (F-14)

MySQL, Redis, Prometheus and Grafana are pinned by digest. Monitoring startup and Linux amd64/arm64 manifest availability were verified. [Dependabot](../.github/dependabot.yml) covers both Compose directories. Confirm discovery of all four images in update logs or generated PRs, including monitoring defaults with overrides. Verify rendering, disposable schema upgrades, integration and monitoring readiness when reviewing updates.
