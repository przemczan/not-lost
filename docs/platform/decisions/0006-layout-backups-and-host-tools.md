# 0006: Layout, backups and host tools

Config and the key live under `/etc/notlost`, data under `/var/lib/notlost`, logs in journald. A daily timer backs up the database. The installer installs `rsync`, `cifs-utils`, `hdparm` and `smartmontools`; ZFS tools are only checked.

> Superseded in part by [0016](0016-guards-for-destructive-operations.md): the installer also installs `gdisk` (for `sgdisk`), and `notlost doctor` also checks for `wipefs`, `lsblk` (util-linux) and `udevadm` (systemd).

## Context

[0002](0002-secrets-and-audit-log.md) keeps the secrets key in a root-only file apart from the database. [0003](0003-runtime-and-root-access.md) splits the web process from a root helper. `nas-sync`'s `install-deps.sh` installs only `jq` and `dialog` and assumes the rest is present (see [research](../research/nas-sync.md)).

## Options weighed

- Layout: like not-unreachable (config and key under `/etc`, data under `/var/lib`); everything under `/var/lib` including the key; config next to the release.
- Host tools: install `rsync`, `cifs-utils`, `hdparm` and `smartmontools` and check the rest; install all; check all and install none.

## Decision

| Path                                  | What                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------- |
| `/opt/notlost/<version>`, `current`   | The releases.                                                                          |
| `/usr/local/bin/notlost`              | The management command, root only.                                                     |
| `/etc/notlost/config.env`             | The config, root-owned.                                                                |
| `/etc/notlost/credentials/master.key` | The secrets key, root only. The helper reads it; the web process cannot.               |
| `/var/lib/notlost/`                   | The database and `backups/`, owned by the service user. The helper reads the database. |
| journald                              | Logs of the web service and the helper. No log files.                                  |

- A systemd timer backs the database up daily into `/var/lib/notlost/backups/`, and at the next boot after a missed day, keeping the last 7. `notlost backup` does it by hand, and also copies `config.env` as `backups/notlost-<timestamp>.config.env` (mode 0600, as the database backups are), pruned with the database backups to the newest 7. A backup is also made before each migration.
- `notlost restore` keeps one `backups/pre-restore.sqlite`, the database as it was before the last restore (the newest only). It is written after the chosen backup is copied next to the database, so restoring `pre-restore.sqlite` undoes a restore.
- Backups do not contain the key. The user keeps a copy of `master.key` apart from the backups and copies backups off the server by their own means. Without the key, secrets in a backup cannot be recovered and the SMB credentials must be entered again. This settles how the key file and the database are backed up without leaking secrets.
- The installer installs `rsync`, `cifs-utils`, `hdparm` and `smartmontools` with apt. It only checks ZFS tools (OpenZFS 2.1 or later, see [snapshots 0004](../../snapshots/decisions/0004-scope-versions-and-failures.md)), and never installs or upgrades ZFS. `notlost setup` and `notlost doctor` report what is missing.

## Consequences

- Backups can be copied around without leaking SMB passwords.
- Restore on a new server needs the key file as well as the database backup.
- The helper unit's sandbox must let it read `/var/lib/notlost` and `/etc/notlost/credentials`; the web unit's must keep `/etc/notlost/credentials` out of reach.
- A host without ZFS installs fine; the app reports the gap instead of failing at install.
- Upgrades leave config, key and data alone, so rollback only needs the pre-migration database backup.

The owners, modes and sandbox settings that follow from this are in the [deployment spec](../deployment-spec.md).
