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
- Preserve the existing integration workflow and portable Docker CLI resolution.
  Do not add automatic infrastructure provisioning or hard-coded Docker paths
  merely to satisfy static analysis. Evaluate the actual trust boundary and
  propose narrowly scoped safeguards separately when evidence warrants them.
- Run the commands required by AGENTS.md; report skipped checks honestly.
  Distinguish unit/API coverage from integration and end-to-end evidence.
- Consider property-based or mutation tests when justified by risk, not as
  mandatory new dependencies for every change.

## CI policy regression tests

Exercise the actual baseline-generation script against temporary Git repositories
with different API and waiver revisions. Cover PR targets, default and feature
pushes, new branches, absent waiver files, invalid metadata and unavailable
history. Verify both generated files and failure exit status. These tests do
not replace verification of GitHub branch protections or independent reviewers.
Report shell-script behavior separately from the native TypeScript source
coverage gate.
