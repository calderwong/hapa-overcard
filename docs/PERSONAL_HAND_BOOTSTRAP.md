# Personal Hand creation with other owners present

The Hand manager exposes **Create Personal Hand** when the current operator has
no canonical personal Hand, even if another operator or Avatar already has a
Hand. Previously, any visible Hand hid the creation action. In Builder, this could leave the current operator without an active Hand when
only an older Hand restricted to Dev Proto existed.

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

Displaying another owner's collection does not establish that the current
operator has an eligible active Hand. Keep bootstrap available while preserving
the existing surface admission check.

The isolated source-onboarding check built and type-checked the package. The
Hand regression passed. Six of 106 tests could not run without adjacent
Avatar Builder and Dev Proto source checkouts; the package check stopped before
the final pack step. Consumer acceptance remains open.
