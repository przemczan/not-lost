# Platform spec

How NotLost v1 is built and deployed. Read it for the agreed scope and terms; open points are in the [README](README.md).

## v1 scope

- A web app deployed on the NAS host, used from the browser.
- A Node.js backend and a React UI built on `@notlost/design-system` (see [design](../design/design-system.md)).
- It replaces the `nas-sync` Bash TUI. `nas-sync` is only a reference; everything is written from scratch.

## Terms

- **NAS host**: the machine that runs NotLost and the USB disks.

## Access and sign-in

- The app binds to a LAN address only. Remote access is the user's own VPN.
- One user: a single admin account, no roles.
- Sign-in uses a local password, stored hashed, with a session cookie.
- The app serves plain HTTP. TLS is optional, through a reverse proxy the user runs.

See [0001](decisions/0001-access-and-sign-in.md).

## Secrets and audit

- SMB passwords and other secrets are encrypted at rest in the database. The key is in a root-only key file on the host.
- Destructive actions (snapshot, pool and sync-delete actions) go to an append-only audit log in the database: who, what, when, result.

See [0002](decisions/0002-secrets-and-audit-log.md).

## Runtime and root access

- NotLost is a native systemd service under its own unprivileged service user, with a hardened unit. No container.
- The web process never runs a root operation. A root helper daemon listens on a Unix socket (systemd socket unit; only the service user may connect) and accepts JSON requests naming one allow-listed operation with typed arguments.
- The allow-list covers USB bind and unbind, `zpool` import and export, `zfs` mount, unmount, snapshot and destroy, SMB mount and unmount, and `rsync` runs with progress and cancel. The helper validates every argument itself.
- Only the helper decrypts SMB passwords: the web process sends a share ID.

See [0003](decisions/0003-runtime-and-root-access.md).

## Install, updates and rollback

- One-line installer from a GitHub Release. It verifies `SHA256SUMS` with its ed25519 signature (active and backup key pinned), then the tarball for the architecture, then runs the tarball's installer.
- Supported hosts: Debian 12 or newer and Ubuntu 24.04 or newer, systemd 252 or newer.
- Releases are in `/opt/notlost/<version>`, with `current` linking to the one in use. The previous release is kept.
- Upgrade by running the installer again or `sudo notlost upgrade`. The database is backed up before migration. A release that fails to start is rolled back automatically; `sudo notlost rollback` does it by hand.
- No update from the UI in v1.

See [0004](decisions/0004-installer-updates-and-rollback.md).

## Management command

`sudo notlost <subcommand>`, root only, at `/usr/local/bin/notlost`. v1 subcommands: `status`, `setup`, `doctor`, `backup`, `restore`, `upgrade`, `rollback`, `reset-admin`, `migrate-nas-sync`, `uninstall [--purge]`, `logs`.

See [0005](decisions/0005-management-command.md).

## Layout, backups and host tools

- Config: `/etc/notlost/config.env`. Secrets key: `/etc/notlost/credentials/master.key`, root only.
- Data and backups: `/var/lib/notlost/`. Logs: journald.
- A daily timer backs up the database, keeping 7; a backup is also made before each migration. Backups do not contain the key, which the user keeps separately.
- The installer installs `rsync` and `cifs-utils`. ZFS tools and `sanoid` are only checked; `notlost doctor` reports them and can install `sanoid` on request.

See [0006](decisions/0006-layout-backups-and-host-tools.md).
