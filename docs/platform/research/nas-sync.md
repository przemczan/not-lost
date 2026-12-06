# nas-sync: platform (runtime, config, secrets, dependencies)

How the reference Bash tool runs on the host, where it keeps state, and what it needs installed. Read it before deciding how NotLost runs, gets root, and stores secrets. It describes `nas-sync`; it is not a design to copy.

Sources: `nas-sync/CLAUDE.md`, `nas-sync/lib/common.sh`, `nas-sync/install-deps.sh`, `nas-sync/config.example.json`.

## Runtime

- A set of Bash scripts run directly on the NAS host (Linux, Proxmox/Debian-style), as root or with `sudo`.
- No build step, tests or package manager. The only entry points are `nas-sync` (TUI) and `sync-to-usb.sh` (cron/CLI).
- All state is process-global shell variables. `nas-sync` uses `set -uo pipefail`, deliberately without `-e`; `sync-to-usb.sh` and `install-deps.sh` use `set -euo pipefail`.

## What needs root

- Writing `/sys/bus/usb/drivers/usb/{bind,unbind}` (USB power).
- `zpool import`, `zpool export`, `zfs mount`, `zfs umount`, `zfs destroy`.
- `/sbin/mount.cifs` and `umount -R` on the SMB mount point.
- `sanoid --cron`.
- `crontab` for the invoking user (root's crontab in practice).

## Dependencies

- Required by the scripts: `jq`, `dialog` (TUI only), `crontab`, `rsync`, `mount.cifs`, `zpool`/`zfs`, `sanoid`.
- `install-deps.sh` installs only `jq` and `dialog`, using `apt-get`. Other tools are assumed present.
- `require_command` prints a hint and exits when a command is missing; `crontab` is required lazily, only when setting a schedule.

## Config and state

- One JSON file: `$NAS_SYNC_CONFIG`, else `${XDG_CONFIG_HOME:-$HOME/.config}/nas-sync/config.json`. It is seeded from `config.example.json` on first run, with mode 600.
- Fields: `mount_path`, `rsync_options`, `devices[]`, `sync_tasks[]` (see the devices and sync research).
- The whole file is read into `CONFIG_JSON` and queried with `jq`. Writes replace the file (`save_config`) and set mode 600. Callers must `load_config` again after a write.
- Under `sudo`, `$HOME` is root's home unless `NAS_SYNC_CONFIG` is set.
- Schedules are not in the config; they live only in the crontab (see the sync research).
- Logs are per-device files in `<config dir>/logs/`.

## Secrets

SMB usernames and passwords are plaintext in `config.json`, protected only by file mode 600. During a run they are written to a `mktemp` file (mode 600) passed to `mount.cifs` as `credentials=`, and deleted right after the mount.

## Security and access

- There is no login, user model or authorisation: whoever can run the script as root can do everything.
- The TUI never takes untrusted input over a network.

## Gotchas

- The `$(...)` trailing-newline behaviour bit the crontab rewrite (see `cron_set_device`).
- Config reads are not locked, so two processes writing at once can lose an update.
- `lib/nc-*.sh` and `lib/tui.sh` are dead code and `lib/dialog-ui.sh` is UI plumbing; none of them carry behaviour worth studying.
