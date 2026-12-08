# Platform

How the app runs on the NAS host, root access, users, secrets and stack. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Deployment spec](deployment-spec.md): paths, owners and modes, the units and their sandbox settings, the start check, rollback and backups.
- [Install guide](install.md): installing, upgrading, rolling back, and the maintainer's release checklist.
- [Helper spec](helper-spec.md): the root helper's protocol, allow-list and argument rules.
- [Research: nas-sync](research/nas-sync.md)
- [Acceptance on the NAS host: v1](research/acceptance-nas.md) and [Manage disk](research/acceptance-nas-disk-management.md)
- [Design system](../design/design-system.md)

## Decisions

- [0001 Access and sign-in](decisions/0001-access-and-sign-in.md): LAN only, one admin with a local password, plain HTTP with optional TLS proxy.
- [0002 Secrets and audit log](decisions/0002-secrets-and-audit-log.md): SMB credentials encrypted in the database with a root-only key file; append-only audit log of destructive actions.
- [0003 Runtime and root access](decisions/0003-runtime-and-root-access.md): native hardened systemd service; unprivileged web process plus a root helper on a Unix socket with an allow-list; only the helper decrypts secrets.
- [0004 Installer, updates and rollback](decisions/0004-installer-updates-and-rollback.md): signed one-line installer from a GitHub Release, side-by-side releases, automatic rollback, no UI updates in v1.
- [0005 The `notlost` management command](decisions/0005-management-command.md): root-only command with eleven v1 subcommands.
- [0006 Layout, backups and host tools](decisions/0006-layout-backups-and-host-tools.md): config and key in `/etc/notlost`, data in `/var/lib/notlost`, logs in journald, daily database backup, host tools installed or checked.
- [0007 Workspace layout](decisions/0007-workspace-layout.md): three apps (server, web, helper) and packages contracts, core, host, design-system, tsconfig.
- [0008 Backend and web stack](decisions/0008-backend-and-web-stack.md): Fastify 5, zod 4, pino; Vite, React 19, React Router, TanStack Query, Tailwind; Vitest.
- [0009 API style and contracts](decisions/0009-api-style-and-contracts.md): REST JSON with zod schemas shared through `packages/contracts`.
- [0010 Persistence](decisions/0010-persistence.md): SQLite with Drizzle for configuration, history and run logs; the server is the only writer.
- [0011 Live run progress](decisions/0011-live-run-progress.md): Server-Sent Events with resume from the database.
- [0012 Scheduling](decisions/0012-scheduling.md): scheduler in the web server, missed runs start on the next start.
- [0013 Helper protocol](decisions/0013-helper-protocol.md): newline-delimited JSON on the Unix socket, allow-listed operations, helper-owned long runs.
- [0014 Host adapters and testing](decisions/0014-host-adapters-and-testing.md): ports with real adapters and fakes; layered tests, real ZFS tests opt-in.
- [0015 File-system port](decisions/0015-file-system-port.md): a file-system-neutral `FileSystemPort` for pools, datasets, zvols, properties, status and scrub, ZFS its only implementation; a `DiskPreparationPort` for wipe and partition table; snapshots stay on `ZfsPort`; callers move in three steps.
- [0016 Guards for destructive operations](decisions/0016-guards-for-destructive-operations.md): the helper re-checks every destructive target (managed USB disk or one being prepared, never internal, system pool or mounted); helper-issued typed confirmations; audit entries by target identity; `gdisk` installed, `wipefs`, `lsblk`, `udevadm` checked.
- [0017 Adding a pool to an added Disk](decisions/0017-adding-a-pool-to-an-added-disk.md): a new Single Pool on an added GPT Disk, in free space, on an empty Partition, or on a destroyed pool's Partition after a typed confirmation of the old name read from its label; the Disk's other Pools exported first and imported again whatever happens.

## Open questions

Each question names the Task expected to settle it, or says it is deferred.

1. Partly settled by "Record disk management acceptance on the NAS host": on the real host, `lsblk`, `wipefs`, `sgdisk` and `udevadm settle` ran under the helper unit's sandbox ([acceptance](research/acceptance-nas-disk-management.md#5-prepare-a-disk)). `zpool labelclear` is still unchecked live: the wiped disk had no ZFS partition, and the real test of it is skipped. Check it on the next wipe of a disk that holds a Pool, or on Destroy pool of a Pool made during a preparation ([0016](decisions/0016-guards-for-destructive-operations.md)).
2. Settled by [0017](decisions/0017-adding-a-pool-to-an-added-disk.md): writing a partition into free space on a Disk NotLost already manages, as Add a pool, on a GPT Disk only.
3. Deferred: a secure erase of a disk; a wipe removes signatures and the partition table only ([0015](decisions/0015-file-system-port.md)).

What `notlost migrate-nas-sync` imports is decided in [sync 0007](../sync/decisions/0007-nas-sync-import.md), and catch-up of missed runs in [sync 0002](../sync/decisions/0002-schedules.md).
