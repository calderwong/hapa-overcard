# Creating a personal Hand

Open the Hand manager while connected to the shared host. Choose **Create Personal Hand** if you do not yet have one. You can still create your Hand when a collection owned by a different operator is visible.

The host creates an empty personal Hand for the current operator and activates it on this surface. Other collections keep their members, permissions and surface lists. An existing personal Hand suppresses the creation control. When the host is offline, reconnect before trying again.

The [Hand regression test](../test/hand.test.mjs) checks that the first collection stays unchanged, the new one is empty and active, and the manager sends only one command. Run `npm run check` to exercise the package and host contracts. Each consumer must separately verify its user interface and permissions.
