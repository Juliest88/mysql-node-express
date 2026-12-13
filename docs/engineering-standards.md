# Engineering standards

## Mandatory

- Preserve the module and layer boundaries in [architecture.md](architecture.md).
  Use the composition root to assemble dependencies; application services consume
  narrow ports, not concrete infrastructure or HTTP objects.
- Follow the naming and ownership rules in [AGENTS.md](../AGENTS.md).
  Data shapes belong in types files; dependency contracts belong in ports files.
  Keep private implementation types local. Avoid runtime and type-only cycles.
- Keep configuration parsing and defaults centralized, validate at startup, and
  preserve fail-fast behavior. Do not read environment variables in use cases.
- Preserve strict TypeScript and explicit type imports. Narrow unknown boundary
  values at runtime. Do not bypass types using any, double casts or suppression.
- Use frozen literal objects and derived unions for closed value sets when needed;
  do not introduce runtime TypeScript enums incompatible with source execution.
- Extract meaningful policy values and repeated identifiers to their owning
  constants module. Do not extract obvious literals just to eliminate literals.

## Recommended

- Apply SOLID pragmatically: one reason to change, narrow substitutable ports,
  composition over inheritance and dependency inversion at external boundaries.
- Prefer cohesive, named operations, early returns and shallow control flow.
  The existing ESLint complexity 15 and nesting 4 warnings are review signals,
  not automatic reasons to split a function.
- Prefer deterministic, pure helpers for transformations and explicit side effects.
  Use immutable values where mutation is not part of the contract.
- Apply DRY to duplicated knowledge, KISS to control flow, and YAGNI to
  abstractions. Two similar functions need not share a generic helper.
- Use consistent domain vocabulary, explicit units in durations and sizes, and
  names that describe intent rather than implementation.
- Comments explain invariants, trade-offs and surprising decisions rather than
  narrating obvious statements. Keep examples and public docs synchronized.

## Context-dependent

Use strategy, adapter, factory or state-machine patterns only when a real
variation, external boundary or lifecycle justifies them. Do not add generic
repositories, service locators, class hierarchies or layers for hypothetical
future needs. Preserve the modular monolith unless an independently justified
architecture decision changes it.

## Operational boundaries

Scripts and CI are part of the engineering surface. Validate external event
metadata and references before use, give failures a nonzero exit status, and
avoid silently falling back to untrusted input. Preserve the ownership boundary
when extracting security-sensitive logic. Keep the implementation shared by
the workflow and its behavioral tests.
