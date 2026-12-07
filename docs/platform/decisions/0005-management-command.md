# 0005: The `notlost` management command

`sudo notlost <subcommand>` manages the installation on the server. v1 has eleven subcommands: status, setup, doctor, backup, restore, upgrade, rollback, reset-admin, migrate-nas-sync, uninstall and logs.

## Context

not-unreachable has a root-only CLI at `/usr/local/bin` for admin work that must not go through the web UI. NotLost needs the same, and the open questions on the admin password and on migrating `nas-sync` config need a place to happen.

## Options weighed

The candidate subcommands were status, setup and doctor, backup, restore, upgrade, rollback, reset-admin, migrate-nas-sync, uninstall and logs. The user chose all of them for v1.

## Decision

The command is installed at `/usr/local/bin/notlost`, runs as root only, and has these v1 subcommands:

| Subcommand                       | What it does                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `status`                         | Version in use, service and helper state, host tool check.                                                            |
| `setup`                          | Checks and installs host tools, and checks the pool and permissions.                                                  |
| `doctor`                         | Same checks as `setup`, reported only.                                                                                |
| `backup`                         | Backs up the database and config now.                                                                                 |
| `restore <file>`                 | Stops the service, puts a backup back, starts the service.                                                            |
| `upgrade [--version <v>]`        | Fetches, verifies and installs the latest or the given release, as in [0004](0004-installer-updates-and-rollback.md). |
| `rollback`                       | Returns to the previous release and the pre-migration database.                                                       |
| `reset-admin`                    | Sets a new admin password, for first run or when it is forgotten.                                                     |
| `migrate-nas-sync <config.json>` | Imports an existing `nas-sync` config.                                                                                |
| `uninstall [--purge]`            | Removes the app; keeps config, key and data unless `--purge`, which asks the user to type a confirmation.             |
| `logs`                           | Wraps `journalctl` for the NotLost units.                                                                             |

## Consequences

- Admin password reset and first-run setup need root on the server, not a web flow. This settles how the admin password is set on first run and reset when forgotten.
- `reset-admin` runs the server package's own `reset-admin` entry as the service user, so the server stays the only writer of the database. It reads the new password from stdin (twice on a terminal, one line when piped), refuses one shorter than 12 characters, stores it hashed, clears the sign-in pause and ends every session. It writes no audit entry. In development: `pnpm --filter @notlost/server admin:reset`.
- `migrate-nas-sync` is a feature of its own: what it imports and how it handles SMB passwords needs its own Task. Its file format and behaviour are not decided here.
- The exact options and output of each subcommand are settled when they are built; this list is the v1 scope.
- `setup` and `doctor` overlap by design: `setup` changes the host, `doctor` only reports.
