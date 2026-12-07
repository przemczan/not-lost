# 0010: Persistence

SQLite through better-sqlite3 in WAL mode, with Drizzle and generated SQL migrations. It holds configuration, run history and run logs. The server is the only writer.

## Context

[0002](0002-secrets-and-audit-log.md) puts encrypted secrets and the audit log in the database. [0006](0006-layout-backups-and-host-tools.md) backs up one database file daily. [0003](0003-runtime-and-root-access.md) has the helper read the database for secrets.

## Options weighed

- SQLite for everything, run logs as capped rows.
- SQLite for configuration and history, run logs as files.
- Postgres.

## Decision

- One SQLite database at `/var/lib/notlost/`, opened with better-sqlite3 in WAL mode. The schema is Drizzle, in `packages/core`; migrations are generated SQL files applied at start (after the backup in [0006](0006-layout-backups-and-host-tools.md)).
- The server's code, run as the service user, is the only writer. That includes the one-shot entries the `notlost` command starts (`reset-admin`, `backup`, `restore`, `import-nas-sync`): root never opens the database to write ([0005](0005-management-command.md)). The helper opens the database read-only, only to read SMB credentials and the identity columns of the known disks (a consequence of [0003](0003-runtime-and-root-access.md)'s known-target rule; see the [helper spec](../helper-spec.md#known-targets)).
- Configuration, run history, the audit log and run logs are tables in the same database. Run logs are stored as rows of lines, capped per run; the cap and retention are set by the sync Task.
- Service logs of the server and the helper go to journald, not the database.

## Consequences

- One file to back up and restore, as [0006](0006-layout-backups-and-host-tools.md) assumes.
- Drizzle runs synchronously through better-sqlite3, so long reads need care in the server's event loop.
- The helper's sandbox needs read access to the database and its WAL files.
- Large logs grow the database; the per-run cap and retention must be set when run history is designed.
