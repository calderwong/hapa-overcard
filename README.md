# Hapa Overcard

Canonical Hapa capability for picking up cards and avatars, carrying a shared Hand across applications, arranging spatial Formations, attaching context to typed application hosts, and explicitly assigning bounded responsibility to processes.

Status: `0.1.1` private pre-release; canonical core, host, React integration, Hand, pickup, spatial overlay, HostTarget slots, migration, sync, policy, and packed conformance are implemented and verified. Consumer migration and release gates remain tracked on the board.

## Why this exists

Hapa Dev Proto contains a strong reference implementation, but its public placement SDK and live app code diverged. Hapa Avatar Builder also contains valuable inventory and 3D held-card mechanics. Copying either implementation into the other app would create a third state system and guarantee drift.

This repo is the maintained-once boundary. Dev Proto, Avatar Builder, and future nodes consume the same package and local state host through thin adapters.

## Invariants

- Placement answers where an entity is shown.
- Attachment answers what context it contributes to a host.
- Formation answers which entities belong together and their semantic roles.
- Responsibility answers who or what may act for a typed process role.
- Visual proximity is never authority.
- Private memory and credential values do not enter portable state.
- Every mutation is revisioned, reversible, and auditable.

## Package surface

One umbrella package exposes generated ESM, CommonJS, and declaration artifacts:

- `@hapa/overcard/core`
- `@hapa/overcard/react`
- `@hapa/overcard/electron`
- `@hapa/overcard/host`
- `@hapa/overcard/host/client` (browser-safe)
- `@hapa/overcard/testing`
- `@hapa/overcard/styles`

The legacy `@hapa/placement-sdk` will temporarily re-export compatible symbols and receive no new behavior. Run `npm run check` to build, type-check, exercise the packed-package imports, and run the contract/host tests.

## Local state host

`@hapa/overcard/host` supplies the loopback HTTP host, file repository, and client. The host is the only shared-state writer; applications submit idempotent commands with an expected revision and subscribe to server-sent events. See [`docs/HOST.md`](docs/HOST.md).

## Consumers

- Hapa Dev Proto: reference host for CSS-3D Overcard, Nexus, and Hell Week.
- Hapa Avatar Builder: first independent consumer for the shared Hand, sixteen menu hosts, avatar/card/deck adapters, and the Tarot Draw 3D field.
- Future Hapa nodes: install a pinned package, declare a node adapter manifest, register entity renderers/resolvers and HostTargets, then run the conformance suite.

## Coordination

Implementation truth lives in this repo and the owning consumer repos. Coordination truth is append-only on the `hapa-app-hapa-avatar-builder` board:

<http://127.0.0.1:5181/?project=hapa-app-hapa-avatar-builder>

Start with [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`docs/ADOPTION_DEPLOYMENT_VERSIONING.md`](docs/ADOPTION_DEPLOYMENT_VERSIONING.md), [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md), [`docs/COMPATIBILITY_MATRIX.md`](docs/COMPATIBILITY_MATRIX.md), [`docs/MIGRATION_RECOVERY_RELEASE_RUNBOOK.md`](docs/MIGRATION_RECOVERY_RELEASE_RUNBOOK.md), [`docs/RELEASE_PIPELINE.md`](docs/RELEASE_PIPELINE.md), and [`docs/PROTOCOL_REFERENCE.md`](docs/PROTOCOL_REFERENCE.md). Ownership decisions are in [`ADR-0001`](docs/decisions/ADR-0001-CANONICAL-OVERCARD-OWNERSHIP.md) and [`ADR-0002`](docs/decisions/ADR-0002-VISUAL-PROXIMITY-IS-NOT-AUTHORITY.md).
