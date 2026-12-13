# Repository review instructions

Use AGENTS.md and the linked standards in files.json as the source of truth.
Apply the review methodology in docs/code-review-guidelines.md. Trace affected
callers and dependencies. Report concrete design and refactoring improvements
with evidence, impact and priority; do not invent mandatory patterns or demand
unrelated changes. Preserve architecture, security and public behavior.

Review CI changes across the complete trust boundary, including scripts that
generate inputs for protected checks. Verify ownership coverage and distinguish
repository configuration from actually enforced independent review. Verify each
finding against the current revision; do not infer approval from a passing gate.
