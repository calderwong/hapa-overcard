# Personal Hand creation with other owners present

The Hand manager exposes **Create Personal Hand** when the current operator has
no canonical personal Hand, even if another operator or Avatar already has a
Hand. Previously, any visible Hand hid the creation action. This left Builder's
`calder` operator without an active Hand when only an older `local-operator`
Hand restricted to Dev Proto existed.

Creation reuses the existing explicit command and shared host. It creates the
current operator's empty collection and active preference; it does not copy
members, merge operator identities, or expand another Hand's surface list.
Existing personal Hands are not duplicated. Offline creation remains disabled.
No schema, host authorization or collection ownership rule changes.

The regression first failed with no Create control, then passed after the
manager change. Build and typecheck pass. The full package run passed 105 of
106 checks offline; the packed-export check lacked a cached scheduler package.
That isolated check passed with normal npm access, qualifying all 106 distinct
checks. Both runs returned to their process baselines. Native Builder delivery
and the Living Light Hand round trip are separate consumer checks; these unit
results do not promote a package release.

Source: Codex /root chat `01a137cc-de1d-7511-ab65-227c92d5bca0`, October 15,
2026. Reuse/lesson: displaying another owner's collection is not proof that the
current operator has an eligible active Hand. Keep bootstrap available without
relaxing the existing surface admission check.

# Creating a personal Hand

Open the Hand manager while connected to the shared host. Choose **Create Personal Hand** if you do not yet have one. You can still create your Hand when a collection owned by a different operator is visible.

The host creates an empty personal Hand for the current operator and activates it on this surface. Other collections keep their members, permissions and surface lists. An existing personal Hand suppresses the creation control. When the host is offline, reconnect before trying again.

The [Hand regression test](../test/hand.test.mjs) checks that the first collection stays unchanged, the new one is empty and active, and the manager sends only one command. Run `npm run check` to exercise the package and host contracts. Each consumer must separately verify its user interface and permissions.
