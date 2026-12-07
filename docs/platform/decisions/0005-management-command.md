# 0005: The `notlost` management command

`sudo notlost <subcommand>` manages the installation on the server. v1 has eleven subcommands: status, setup, doctor, backup, restore, upgrade, rollback, reset-admin, migrate-nas-sync, uninstall and logs.

## Context

not-unreachable has a root-only CLI at `/usr/local/bin` for admin work that must not go through the web UI. NotLost needs the same, and the open questions on the admin password and on migrating `nas-sync` config need a place to happen.

## Options weighed

The candidate subcommands were status, setup and doctor, backup, restore, upgrade, rollback, reset-admin, migrate-nas-sync, uninstall and logs. The user chose all of them for v1.

## Decision

The command is installed at `/usr/local/bin/notlost`, runs as root only, and has these v1 subcommands:

| Subcommand                       | What it does                                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `status`                         | Version in use, service and helper state, host tool check.                                                                       |
| `setup`                          | Runs the `doctor` checks, installs a missing rsync, cifs-utils, hdparm or smartmontools (never ZFS), and fixes owners and modes. |
| `doctor`                         | Same checks as `setup`, reported only.                                                                                           |
| `backup`                         | Backs up the database and config now.                                                                                            |
| `restore <file>`                 | Stops the service, puts a backup back, starts the service.                                                                       |
| `upgrade [--version <v>]`        | Fetches, verifies and installs the latest or the given release, as in [0004](0004-installer-updates-and-rollback.md).            |
| `rollback`                       | Returns to the previous release and the pre-migration database.                                                                  |
| `reset-admin`                    | Sets a new admin password, for first run or when it is forgotten.                                                                |
| `migrate-nas-sync <config.json>` | Imports an existing `nas-sync` config.                                                                                           |
| `uninstall [--purge]`            | Removes the app; keeps config, key and data unless `--purge`, which asks the user to type a confirmation.                        |
| `logs`                           | Wraps `journalctl` for the NotLost units.                                                                                        |

## Consequences

- Admin password reset and first-run setup need root on the server, not a web flow. This settles how the admin password is set on first run and reset when forgotten.
- `reset-admin` runs the server package's own `reset-admin` entry as the service user, so the server stays the only writer of the database. It reads the new password from stdin (twice on a terminal, one line when piped), says the minimum length in its prompt and refuses one shorter than 6 characters as soon as it is typed, stores it hashed, clears the sign-in pause and ends every session. It writes no audit entry. In development: `pnpm --filter @notlost/server admin:reset`.
- `migrate-nas-sync` runs the server's own `import-nas-sync` entry as the service user, with the config on stdin and the web service stopped, then started again if it was running. What it imports and how is decided in [sync 0007](../../sync/decisions/0007-nas-sync-import.md).
- The root command never writes the database and never handles the key. The same rule covers `restore`: the server's entry checks the backup (integrity, and a schema newer than this release) as the service user before the service is stopped, so a bad file causes no downtime. Then it stops the service and swaps the file in.
- `uninstall --purge` asks for `purge notlost` typed on a terminal, and refuses, changing nothing, when there is none.
- The exact options and output of each subcommand are settled when they are built; this list is the v1 scope.
- `setup` and `doctor` overlap by design: `setup` changes the host, `doctor` only reports.
