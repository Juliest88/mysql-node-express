# Refactoring guidelines

Preserve externally visible behavior unless a behavior change is explicitly
requested and documented. Start with characterization or regression tests for
affected paths. Map callers and dependency direction before moving code.

Prefer extracting cohesive behavior, removing duplicated policy, narrowing
interfaces, reducing avoidable nesting and separating IO from decisions.
Move constants, types and helpers to the owning feature; share only where there
is genuine common responsibility. Preserve explicit exports and avoid cycles.

Do not split files just to meet line counts, replace understandable code with
clever abstractions, introduce unused extension points or mix broad formatting
changes with functional changes. Keep commits independently reviewable.

For persistence and concurrency changes, preserve lock ordering, atomic audit
writes, token rotation and unknown-commit reconciliation. Test before and after.
For performance refactors, measure representative workloads and verify that
security and correctness are unchanged.

For CI and security refactors, map input provenance, output consumers, workflow
permissions and code ownership before extracting a helper. Use behavioral
regression tests against the same implementation used by the workflow. Preserve
fail-closed behavior and independently approved policy; document any operational
prerequisite that cannot be verified from the source tree.
