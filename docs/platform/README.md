# Platform

How the app runs on the NAS host, root access, users, secrets and stack. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)
- [Design system](../design/design-system.md)

## Decisions

- [0001 Access and sign-in](decisions/0001-access-and-sign-in.md): LAN only, one admin with a local password, plain HTTP with optional TLS proxy.
- [0002 Secrets and audit log](decisions/0002-secrets-and-audit-log.md): SMB credentials encrypted in the database with a root-only key file; append-only audit log of destructive actions.
- [0003 Runtime and root access](decisions/0003-runtime-and-root-access.md): native hardened systemd service; unprivileged web process plus a root helper on a Unix socket with an allow-list; only the helper decrypts secrets.
- [0004 Installer, updates and rollback](decisions/0004-installer-updates-and-rollback.md): signed one-line installer from a GitHub Release, side-by-side releases, automatic rollback, no UI updates in v1.
- [0005 The `notlost` management command](decisions/0005-management-command.md): root-only command with eleven v1 subcommands.
- [0006 Layout, backups and host tools](decisions/0006-layout-backups-and-host-tools.md): config and key in `/etc/notlost`, data in `/var/lib/notlost`, logs in journald, daily database backup, host tools installed or checked.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. Which framework, database, job runner and API style does the stack use? (Grilling: architecture and stack)
2. How are scheduled runs triggered when the web service is not running? (Grilling: architecture and stack)
3. What exactly does `notlost migrate-nas-sync` import, and what happens to the SMB passwords in the old config? (no Task)
4. What are the helper's allow-listed operations and their argument rules, exactly? (Grilling: architecture and stack)
5. Where are the release signing keys generated and kept, and how is the release built and published? (no Task)
6. Which sandbox settings do the web unit and the helper unit need to work with the host's ZFS, sysfs and mounts? (no Task)
