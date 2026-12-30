# Engineering essentials

- Keep changes focused, simple, type-safe and consistent with existing architecture and naming. Reuse existing definitions; preserve ports, composition root, HTTP adapters and SQL repositories.
- Preserve authorization, parameterized SQL, validation, transactions, token lifecycle, security gates and public contracts. Never weaken safeguards.
- Inspect relevant files first; expand only when justified. Consult relevant sections of [detailed engineering rules](docs/agent-engineering-reference.md) and linked standards on demand; read architecture decisions before changing boundaries.
- Avoid full-repository scans, unrelated logs and repeated audits. Use concise test output; stop at the requested scope.
- Update affected tests and documentation. Follow existing verification requirements in the detailed rules before pushing; use disposable MySQL/Redis for integration checks. Never use production data. Report actual verification and blockers.
