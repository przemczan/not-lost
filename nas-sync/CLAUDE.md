# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Bash-based TUI tool for managing an external USB backup drive on a home NAS: USB power
(bind/unbind via sysfs), ZFS pool import/export/mount, SMB→local rsync backup tasks, and
ZFS snapshots (via sanoid). No build step, no test suite, no package manager — it's a set of
shell scripts meant to run directly on the NAS host (Linux, root/sudo).

## Running

```bash
sudo ./nas-sync                                   # interactive dialog-based TUI
sudo ./sync-to-usb.sh --yes --snapshot            # non-interactive, e.g. from cron
sudo ./sync-to-usb.sh --dry-run --device usb2
sudo ./sync-to-usb.sh --yes --task backups        # run a single task; device is inferred from it
sudo ./install-deps.sh                            # installs jq + dialog
```

Config lives at `~/.config/nas-sync/config.json` (mode 600), seeded from
`config.example.json` on first run. Override the path with `NAS_SYNC_CONFIG=/path`.
`sync-to-usb.sh` picks its device from `NAS_SYNC_DEVICE_ID` (default `usb2`).

There is no test suite. Validate changes by running `./nas-sync` (or `sync-to-usb.sh
--dry-run`) on a machine with `dialog`/`jq` installed — most logic (USB sysfs binding,
`zpool`/`zfs`, `mount.cifs`) only works meaningfully on Linux with real hardware/pools.

## Architecture

Everything is sourced, not executed, as a library: `nas-sync` and `sync-to-usb.sh` both
`source lib/common.sh`, which in turn sources the rest via `source_libs()`. There is no
other entry point — all state is process-global shell variables/functions, not passed
through return values.

- **`lib/common.sh`** — bootstraps config path resolution (`CONFIG_FILE`), dependency
  checks (`require_core_deps`/`require_tui_deps`), and config CRUD. `CONFIG_JSON` is a
  global holding the whole config as a JSON string; every read helper (`device_by_id`,
  `tasks_for_device`, etc.) is a `jq` query over it. Every write helper (`add_device`,
  `update_sync_task`, ...) reassigns `CONFIG_JSON` via `save_config`, which refuses anything
  but a JSON object (a failed `jq` gives `""`) and replaces the file by rename, mode 600. **After any mutation, callers must `load_config` again**
  to refresh `CONFIG_JSON` in the current shell — this pattern repeats throughout `nas-sync`.
- **`lib/usb.sh`** — USB power control via `/sys/bus/usb/drivers/usb/{bind,unbind}`.
  Devices are identified by sysfs bus/port id (e.g. `usb2`, `2-1.3`), which can shift
  across reboots, so `usb_device_fingerprint` (vendor:product:serial) plus
  `device_configured_identity` lets a configured device be re-recognized under a new
  bus id. `usb_wakeup`/`usb_standby` chain USB bind/unbind with ZFS import/export.
- **`lib/zfs.sh`** — thin wrappers over `zpool`/`zfs` (import/export/mount/status),
  always checking `zfs_pool_imported` first to make operations idempotent.
- **`lib/sync.sh`** — mounts an SMB source via `mount.cifs`, runs `rsync` against a
  local ZFS-backed destination, then unmounts. `sync_run_tasks` is the shared orchestrator
  used by both the TUI (`menu_sync_run`) and the cron script (`sync-to-usb.sh`), driven by
  three env flags: `SYNC_DRY_RUN`, `SYNC_SNAPSHOT`, `SYNC_SLEEP_AFTER`. Every run shares one
  mount point, so callers take `sync_lock` (an `flock` beside the config) first: `sync-to-usb.sh`
  before it clears the mount point, the TUI around `sync_run_tasks`. The share is mounted `ro`,
  and a task whose destination isn't on a mounted dataset of the device's pool (`findmnt`) is refused.
- **`lib/snapshot.sh`** — snapshot list/remove via `zfs`, and creation delegated entirely
  to `sanoid --cron` (snapshot retention policy lives in sanoid's own config, not here).
- **`lib/cron.sh`** — manages one crontab entry per *device*, so all of a device's enabled
  sync tasks run together in a single USB wake/sleep cycle instead of one per task. Each
  managed line is built by `cron_device_command` (`sync-to-usb.sh --yes --device <id>
  [--snapshot]`, logged to `$(dirname "$CONFIG_FILE")/logs/<id>.log`) and tagged with a
  trailing `# nas-sync-device:<id>` comment, which `cron_get_device_line`/`cron_remove_lines`
  use (`[[ "$line" == *"$tag" ]]`, i.e. exact suffix match) to find/replace/remove just that
  device's entry in `crontab -l` without touching anything else in the user's crontab.
  `cron_set_device`/`cron_remove_device` also sweep away any lines still carrying the older
  per-task tag (`# nas-sync-task:<id>`, via the private `cron_legacy_task_tag`) for that
  device's *current* tasks, whenever they rewrite that device's entry — this couples `cron.sh`
  to `tasks_for_device` (a `lib/common.sh` global), not just `CONFIG_FILE`. This sweep is
  best-effort, not a guarantee: it only runs when a device's schedule is touched again, and it
  can't find a legacy line for a task already deleted from `config.json`. Anyone upgrading from
  the old per-task scheme should check `crontab -l` by hand for leftover `nas-sync-task:` lines. **The crontab is the only source of truth for schedules — nothing is
  persisted in `config.json`.** `cron_set_device` is the one function that hard-requires
  `crontab` to exist (`require_cron_deps`); read/remove helpers (`cron_device_schedule`,
  `cron_remove_device`) degrade to a no-op/empty result if it's missing, since callers invoke
  `cron_remove_device` implicitly on device deletion and that must not abort the whole TUI.
  Deleting an individual sync task does *not* touch its device's schedule — the schedule
  re-resolves `enabled_tasks_for_device` at cron-fire time, so it adapts on its own. Gotcha
  already hit once: because `$(...)` strips trailing newlines, splicing a new line onto
  `cron_remove_lines`'s output needs an explicit `$'\n'` separator — see the comment in
  `cron_set_device`.
- **`lib/dialog-ui.sh`** — the actual TUI primitives used by `nas-sync`, wrapping the
  `dialog` ncurses tool (`dlg_menu`, `dlg_form`, `dlg_yesno`, `dlg_checklist`, ...). Convention:
  every `dlg_*` function returns shell-true/false for OK/Cancel and puts the result in the
  global `DIALOG_RESULT` (dialog exit code 255/Esc is treated as cancel).
- **`lib/nc-*.sh` and `lib/tui.sh` are dead code** — a raw-terminal (`tput`-based) menu
  framework and a `gum`-based wrapper, respectively. Neither is sourced by `source_libs()`
  in `common.sh` and neither is reachable from `nas-sync` or `sync-to-usb.sh`. Don't extend
  them expecting them to run; the live UI layer is `dialog-ui.sh` only.

## Data model

Config is one JSON file: `mount_path`, `rsync_options` (rsync short-flags, e.g. `artzh`),
`devices[]` (`id`/`label`/`pool`/optional `identity`), and `sync_tasks[]` (`id`/`device_id`/
`source`/`destination`/`username`/`password`/`enabled`). SMB credentials are stored in
plaintext in this file. The real `config.json` (at `~/.config/nas-sync/config.json`) is
gitignored; only `config.example.json`, with placeholder values, is committed.

## Conventions used throughout

- `set -uo pipefail` (main scripts) — deliberately not `-e`, since many functions rely on
  command failures being checked explicitly (`if ! zfs_pool_export ...`) rather than
  aborting the script.
- Menu/form functions return a JSON blob or newline-separated values via a global
  (`DIALOG_RESULT`, `CONFIG_JSON`) rather than stdout capture, to avoid subshell scoping
  issues with `dialog`'s stderr/stdout split (see the comment at the top of `dialog-ui.sh`).
- `dialog` checklist results are space-separated *quoted* tags — parsed with `eval
  "arr=($selected)"` (see `menu_sync_run`, snapshot removal in `nas-sync`) rather than naive
  word-splitting, since tags may contain spaces.
