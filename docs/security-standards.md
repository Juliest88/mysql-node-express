# Security standards

Mandatory: preserve authentication, authorization, field allowlists, input
validation, rate limits, token hashing, secret redaction and least privilege.
Do not trust client roles, forwarded headers without configured trusted proxies,
database rows without appropriate guards or external error text.

Use the established parameterized SQL boundary. Never concatenate untrusted SQL;
dynamic identifiers need the existing business allowlist. Keep migration credentials
separate from runtime credentials. Preserve transaction atomicity, lock ordering,
audit durability and unknown-commit handling; do not blindly retry mutations.

Never log passwords, raw tokens, secrets or personal data unnecessarily. Keep
dependency and container pinning, vulnerability gates and history scanning intact.
CI installs both locked dependency trees with `npm ci --ignore-scripts` (using
`--prefix tools` for tooling) to prevent implicit lifecycle execution. Validate
native dependency loading and tooling functionality when changing dependencies.
Never rewrite applied SQL migrations: migration 005 intentionally preserves
`updated_at` during role backfill, as verified by the schema-upgrade check.
A waiver requires narrow scope and independent approval, except as specified
below for sole-maintainer container vulnerability exceptions; follow the documented
default-branch policy. Protect the workflow and its security-critical helpers,
including `scripts/api/api-compatibility-baseline.sh`, with independent code-owner
review. Do not assume repository configuration alone proves that GitHub branch
protections are enforced.

Review threat paths, failure behavior and actual authorization coverage. Do not
disable checks or introduce permissive fallback behavior for convenience.

For the API compatibility gate, keep the comparison revision and trusted waiver
revision separate. Reject unsupported events, malformed references and missing
commit history. Do not assume a read-only oasdiff mount establishes the
provenance of generated inputs. Protect CODEOWNERS itself, the workflow,
the baseline helper and the waiver file; use independently approved policy-only
changes and enforce review on the default branch. See
[policy approvals](../README.md#compatibility-policy-approvals).

### Sole-maintainer vulnerability exceptions

While the project has no independent reviewer, the maintainer may self-approve
a container vulnerability exception only if:

- No fixed package is available in the runtime distribution.
- It names one CVE and one package version, and expires within 30 days.
- The pull request records reachability evidence and states that no independent review took place.
- All required checks pass.

This does not apply to API compatibility waivers. Renewal requires new evidence.
Remove this section once an independent reviewer is available.
