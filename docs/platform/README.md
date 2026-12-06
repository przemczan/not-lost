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
- [0007 Workspace layout](decisions/0007-workspace-layout.md): three apps (server, web, helper) and packages contracts, core, host, design-system, tsconfig.
- [0008 Backend and web stack](decisions/0008-backend-and-web-stack.md): Fastify 5, zod 4, pino; Vite, React 19, React Router, TanStack Query, Tailwind; Vitest.
- [0009 API style and contracts](decisions/0009-api-style-and-contracts.md): REST JSON with zod schemas shared through `packages/contracts`.
- [0010 Persistence](decisions/0010-persistence.md): SQLite with Drizzle for configuration, history and run logs; the server is the only writer.
- [0011 Live run progress](decisions/0011-live-run-progress.md): Server-Sent Events with resume from the database.
- [0012 Scheduling](decisions/0012-scheduling.md): scheduler in the web server, missed runs start on the next start.
- [0013 Helper protocol](decisions/0013-helper-protocol.md): newline-delimited JSON on the Unix socket, allow-listed operations, helper-owned long runs.
- [0014 Host adapters and testing](decisions/0014-host-adapters-and-testing.md): ports with real adapters and fakes; layered tests, real ZFS tests opt-in.

## Open questions

Each question names the decision Task expected to settle it, or "no Task".

1. What exactly does `notlost migrate-nas-sync` import, and what happens to the SMB passwords in the old config? (no Task)
2. What are the helper's allow-listed operations and their argument rules, exactly? (no Task; written in the helper's spec when it is built)
3. How many missed scheduled runs are caught up on start, and when is a late run skipped? (Grilling: sync jobs, schedules and run history)
4. Where are the release signing keys generated and kept, and how is the release built and published? (no Task)
5. Which sandbox settings do the web unit and the helper unit need to work with the host's ZFS, sysfs and mounts? (no Task)
