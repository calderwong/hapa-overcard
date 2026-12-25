# Hapa Overcard API / CLI / UI Parity

| Surface | Verified contract | Evidence |
| --- | --- | --- |
| API | Loopback shared-state host with health, capabilities, snapshot, command, and SSE routes. | `src/host/server.ts`, `docs/API.md`, host/client tests. |
| CLI | Release verification and safe consumer adapter scaffold. | `bin/hapa-overcard.mjs`, `docs/CLI.md`. |
| UI | Shared React Hand/slot UI plus Electron capability channels for consumer integration. | `src/react/`, `src/electron/`, `docs/UI.md`. |

Parity means the same package contracts, stable IDs, capability envelope, and
provenance rules are available to every surface. It does not mean a consumer
is trusted, authorized, or running; those are separate, explicit runtime facts.

## Operator and integrator checks

The [host API](../docs/API.md) is optional and consumer-owned. Use [the operator guide](../docs/OPERATOR_GUIDE.md) for interactions. The [CLI](../docs/CLI.md) handles adoption and releases. Package verification covers fixtures, with live consumer behavior checked separately.

| Capability | API | CLI | UI | Data source | Auth | Verification | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Discover a host | `GET /health` and `GET /capabilities` | No host probe in the package CLI | Consumer connection indicator | Revision and hash tip from the shared host | Consumer origin policy and bearer when configured | Compare both envelopes with the host tests | partial |
| Create a personal Hand | `GET /snapshot`, `POST /commands` | Consumer adapter only | Hand manager, Create Personal Hand | File repository, revisioned collection records | Writable host connection and operator identity | Run `npm run check` with the sibling adapters. [Regression](../test/hand.test.mjs) confirms the prior collection is unchanged. | verified |
| Follow changes | `GET /events?afterRevision=N` | Browser-safe host client | Shared Hand across two consumers | Journal replay followed by live events | Same host credentials and origin checks | The two-app fixture in `npm run check` exercises synchronization. Recheck after a real reconnect. | partial |
| Adopt a release | No host endpoint | `hapa-overcard verify-release` then `scaffold` with explicit arguments | No installer UI | Release manifest, package and adapter lock | Consumer filesystem access and promoted release | Compare the artifact digest. Scaffolding writes files and requires a chosen consumer. | partial |

The verified creation row covers the React and repository fixture only. It conveys no package release, host availability or additional permission.
