# Hapa Overcard Agent Guide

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
- A commit does not authorize a push, merge, release, or deployment beyond the authority explicitly granted for the task.
- If a required verification fails, do not call the work complete; record the exact blocker and leave the repository in a reviewable state.
