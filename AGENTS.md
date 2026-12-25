# Hapa Overcard Agent Guide

<!-- HAPA_ECOSYSTEM_AGENT_CONTEXT_START -->
## Ecosystem stage and claim discipline

- Treat this repository's Hapa-facing work as **First Pass / Prototype Stage** unless the owning docs explicitly declare a narrower, evidence-backed maturity for the capability in scope. Never imply a general stability, compatibility, availability, support, or production-readiness guarantee.
- `Core` means important to current ecosystem operation, not production-ready. Preserve explicit local states such as released, verified, MVP, scaffold, deprecated, or archive/reference, and keep each claim bounded to its evidence.
- Use Hapa as an artist kit: apps/nodes are work surfaces or specialized paints, Cards/Decks are reusable swatches and recipes, agents are paintbrushes, and protocols keep the canvas attributable and reversible. Begin from the nearest existing app, Card, agent pattern, or protocol as a jump-off point; inspect it, adapt it, verify it, and write useful evidence back.
- Preserve origin ownership, custody, authority, privacy, licenses, upstream attribution, and lineage. Hapa presence or integration never transfers upstream ownership.
- The open invite to for-profit and nonprofit teams is exploratory. Do not imply partnership, endorsement, acceptance, compatibility, decentralization, funding, nonprofit status, commerce capability, or commercial terms without separate evidence and explicit human approval.
- Canonical guidance: `$HAPA_FRONT_DOOR_ROOT/docs/ECOSYSTEM_STAGE_AND_PARTICIPATION.md` ([public copy](https://github.com/calderwong/hapa/blob/main/docs/ECOSYSTEM_STAGE_AND_PARTICIPATION.md)).
<!-- HAPA_ECOSYSTEM_AGENT_CONTEXT_END -->

## Capability orientation for agents

- **Paint/shared technique:** portable Hand/Deck state, Placement, Formation,
  typed attachments, and bounded ResponsibilityBinding across Hapa apps.
- **Jump-off rule:** adopt the package through a thin consumer adapter and run
  conformance; do not copy shared source into the consumer.
- **Current claim:** `0.1.1` is a private pre-release and the manifest remains
  `implementation-in-progress`. Passing package and host tests do not imply
  npm publication, stable public API, or universal consumer compatibility.
- **Authority rule:** cards carry context and constraints, not permissions.
  Visual proximity, placement, attachment, or a responsibility label cannot
  override the host app's authentication and authorization.
- **Ownership:** this repo owns shared contracts and implementations. Each
  consumer retains native data, domain decisions, permissions, rendering,
  process lifecycle, and provenance.

## Node role

`hapa-overcard` is the canonical codebase for the Hapa Overcard capability: shared Hands and Decks, reversible Placement, semantic Formation, typed host attachments, ResponsibilityBinding, immutable runtime context, live cross-app state, and their reusable interaction/test infrastructure.

The operator-facing name is **Overcard**. The semantic layer within it is the **Formation Control Plane**.

## Source of truth

- Canonical root: this repository root.
- Architecture decision: `docs/decisions/ADR-0001-CANONICAL-OVERCARD-OWNERSHIP.md`.
- Architecture overview: `docs/ARCHITECTURE.md`.
- Package manifest: `package.json`.
- Node manifest: `hapa-node.json`.
- Coordination board: `hapa-app-hapa-avatar-builder` in Hapa Overwatch Kanban.
- Hapa Dev Proto is the reference consumer, not the owner of shared behavior.
- Hapa Avatar Builder is the first independent consumer.

## Ownership boundary

This repo owns shared schemas, validators, reducers, commands, migrations, host/repository, React behavior/components, Electron bridges, capability negotiation, event contracts, test fixtures, conformance checks, and feature styling/theming hooks.

Consumer repos may own only thin adapters for native entity resolution/rendering, host/process declaration, source-owned context filtering, navigation/launch integration, and projection into their native process runtime.

Do not copy shared Overcard source into a consumer app. Do not add new behavior to the legacy `@hapa/placement-sdk`; it is a migration alias only.

## Safety boundaries

- Visual placement never activates authority.
- Store references and privacy-safe summaries, not raw private memory or credential values.
- A card or avatar may constrain effective permission; it cannot grant permission by itself.
- Keep authority-bearing attachments staged until explicit activation.
- Preserve app-owned IDs, revisions, provenance, and rollback paths.
- Treat all event journals as append-only.
- Do not mutate either consumer's runtime data while building package contracts or tests.

## Board writeback

Before implementation, append a task start/move event to `hapa-app-hapa-avatar-builder`. Record blockers immediately. Move a task to Done only after its acceptance checks and verification evidence are appended.

Board URL:

```text
http://127.0.0.1:5181/?project=hapa-app-hapa-avatar-builder
```

## Verification

```bash
npm test
npm run check
```

As package, host, and consumer surfaces land, add their narrow checks here and keep the board evidence current.

## Completion Commit Protocol

- Source or documentation work is not complete until its relevant checks pass and the intended changes are captured in a focused commit.
- Inspect `git status` and the staged diff; stage only files that belong to the task.
- Never commit credentials, tokens, runtime databases, logs, generated media, build output, private payloads, or workstation-specific absolute paths.
- Use a focused commit message and preserve the repository's configured identity; never rewrite global Git identity.
- Push what you commit, at once. Code and documentation always sync to this repository's home on GitHub, public or private, and nobody asks Calder about it. Data that a running copy made follows `.hapa/sync.json`; without a rule it stays. Keys never go. Never force. The rule: [Code, documentation and data](https://github.com/calderwong/hapa/blob/main/docs/CODE_DOCS_AND_DATA.md).
- If a required verification fails, do not call the work complete; record the exact blocker and leave the repository in a reviewable state.


## New Application Build Gate

Whenever an agent picks up, resumes, or receives a handoff for a new application build task, it MUST complete this gate before implementation:

1. Re-read `$HAPA_FRONT_DOOR_ROOT/docs/HAPA_PROTOCOL_STANDARDS.md` on every pickup, resume, or handoff; a prior task review does not carry forward.
2. Confirm the intended app root and repository boundary. Every new standalone app MUST be initialized as its own Git repository before implementation files are created. If the app intentionally belongs in a monorepo, verify that the app path is tracked by that repository before implementation; do not create an accidental nested repository.
3. Inspect `git status --short --branch`, then establish or update the app README and `AGENTS.md` so Hapa standards remain visible inside the repository.
4. Record the standards review and verified repository root in the task, handoff, session note, or append-only board evidence.
