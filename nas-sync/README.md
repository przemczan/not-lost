# nas-sync

Interactive dialog-based tool for managing external USB backup drives: USB power control, ZFS pools, SMB/rsync sync tasks, and snapshots.

## Requirements

- Linux host with root/sudo access
- [dialog](https://invisible-island.net/dialog/) — ncurses menus
- [jq](https://jqlang.org/) — config management
- `rsync`, `mount.cifs`, `zpool`, `zfs`, `sanoid` — same as the original backup workflow
- `flock`, `findmnt` (util-linux) — one sync at a time, and a check that each destination is on its pool
- `cron`/`crontab` — only needed if you use per-device scheduling (see below)

## Installation

```bash
cd nas-sync
chmod +x nas-sync sync-to-usb.sh install-deps.sh
sudo ./install-deps.sh    # installs jq and dialog
```

```bash
sudo apt-get install -y jq dialog   # or manually
```

## First run

```bash
sudo ./nas-sync
```

On first launch, copies `config.example.json` to `~/.config/nas-sync/config.json` (mode `600`).

Override config: `NAS_SYNC_CONFIG=/path/to/config.json sudo ./nas-sync`

## Controls

| Key | Action |
|-----|--------|
| ↑ ↓ | Move |
| Enter | Select / OK |
| Esc / Cancel | Back |
| Tab | Switch buttons |
| Space | Toggle checklist items |

## Screens

1. **USB devices** — list with `[active]` / `[asleep]` / `[unknown]`
2. **Device actions** — wake, sleep, ZFS, sync, snapshots
3. **Sync tasks** — create / edit / delete / run (dry-run, snapshot, sleep options) / manage the device's cron schedule
4. **Manage devices** — add / edit / remove configured USB entries

Sleep always refuses unbind until the ZFS pool is exported (prompts to unmount if mounted).

## Automation (cron)

```bash
sudo ./sync-to-usb.sh --yes --snapshot
sudo ./sync-to-usb.sh --dry-run --device usb2
sudo ./sync-to-usb.sh --yes --task backups           # run one task by id (any enabled state)
```

- `NAS_SYNC_DEVICE_ID` — default device (default: `usb2`)
- `NAS_SYNC_CONFIG` — config file path
- `--task TASK_ID` — runs only that task; its `device_id` is used automatically (overrides `--device`).
  Skips (exit 0) if the task is disabled.

### Managing schedules from the TUI

**Sync tasks → Manage cron schedules** lets you set/update/remove a single crontab entry per
*device* without leaving `nas-sync`. That one entry runs every enabled sync task for the
device in one wake/sleep cycle — no separate schedules per task, so multiple tasks on the
same device never wake the drive more than once. Each entry:

- runs `sync-to-usb.sh --yes --device <device_id> [--snapshot]` on the cron expression you enter (5 fields, e.g. `0 3 * * *`)
- logs to `~/.config/nas-sync/logs/<device_id>.log` (or alongside `NAS_SYNC_CONFIG`, if set)
- is tagged with a trailing `# nas-sync-device:<device_id>` comment in `crontab -l`, so it can be found and
  replaced/removed cleanly without touching any other cron entries you manage by hand

Deleting a sync task does *not* remove or change the device's schedule — it just runs one
fewer task next time the schedule fires. Deleting the device itself removes its schedule.
