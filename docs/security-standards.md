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
A waiver requires narrow scope and independent approval; follow the documented
default-branch policy. Protect the workflow and its security-critical helpers,
including `scripts/api-compatibility-baseline.sh`, with independent code-owner
review. Do not assume repository configuration alone proves that GitHub branch
protections are enforced.

Review threat paths, failure behavior and actual authorization coverage. Do not
disable checks or introduce permissive fallback behavior for convenience.
