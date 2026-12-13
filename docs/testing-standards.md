# Testing standards

- Preserve the existing source coverage gate and all architecture, naming,
  lint, dependency and security checks. Coverage is necessary, not proof of quality.
- Test observable behavior and invariants rather than private implementation
  details. Include success, failure, boundary and adversarial cases.
- Use explicit barriers and controlled promises for concurrent tests rather than
  sleeps that assume scheduling. Avoid uncontrolled wall-clock dependence.
- Use injected dependencies and small realistic fixtures. Do not weaken
  assertions, mock away the behavior under test or exclude files to pass coverage.
- Exercise real MySQL and Redis in disposable integration environments for
  persistence, transaction, readiness, rate limiting and failure-handling changes.
  Never use production credentials or data.
- Run the commands required by AGENTS.md; report skipped checks honestly.
  Distinguish unit/API coverage from integration and end-to-end evidence.
- Consider property-based or mutation tests when justified by risk, not as
  mandatory new dependencies for every change.
