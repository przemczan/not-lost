# nas-sync: sync tasks, runs and schedules

How the reference Bash tool mounts an SMB share, runs rsync to a ZFS-backed folder, and schedules runs with cron. Read it before designing sync jobs, runs, schedules and history. It describes `nas-sync`; it is not a design to copy.

Sources: `nas-sync/lib/sync.sh`, `nas-sync/sync-to-usb.sh`, `nas-sync/lib/cron.sh`, `nas-sync/lib/common.sh`, `menu_sync_*` in `nas-sync/nas-sync`, `nas-sync/config.example.json`.

## Data model

A sync task is `{id, device_id, source, destination, username, password, enabled}`. Global settings are `mount_path` (default `/mnt/sync_share`) and `rsync_options` (default `artzh`). Credentials are stored in plaintext in `config.json`.

- `source` is an SMB path like `//nas.example.local/backups`.
- `destination` is a local path on the pool, like `/external-backup/backups`.
- Task CRUD is in `common.sh`: `add_sync_task`, `update_sync_task`, `set_sync_task_enabled`, `remove_sync_task`.

## Entry points

- Interactive: `menu_sync_run` in `nas-sync`. A checklist of enabled tasks (all on by default), then run options: normal, dry run, dry run + snapshot, snapshot + sleep after, all.
- Non-interactive: `sync-to-usb.sh [--dry-run] [--yes] [--snapshot] [--device ID] [--task ID]`. Device defaults to `$NAS_SYNC_DEVICE_ID`, else `usb2`. `--task` infers the device and runs one task even when disabled.

The two entry points differ in wake and sleep:

- `sync-to-usb.sh` always wakes the device first (`usb_wakeup`) and always sets `SYNC_SLEEP_AFTER=true`.
- The TUI does not wake the device in `menu_sync_run`; the user wakes it from the device dashboard (`menu_device_dashboard`, "Wake device"). Sleep after is opt-in.

## Run order (`sync-to-usb.sh` then `sync_run_tasks`)

1. Validate the device and task. A disabled `--task` exits 0 with "skipping".
2. Confirm unless `--yes` or `--dry-run`.
3. `sync_ensure_mount_clear`: if `mount_path` appears in `mount`, run `umount -R`, then re-check.
4. `usb_wakeup` (see the devices research).
5. Collect task ids: the single task, or every enabled task of the device. Exit 1 if none.
6. `sync_run_tasks` runs `sync_ensure_mount_clear` once more, then for each task `sync_run_task`:
   - require the destination directory to exist;
   - `sync_ensure_mount_clear` again;
   - write a `mktemp` credentials file (mode 600) with `username=` and `password=`;
   - `/sbin/mount.cifs <source> <mount_path> -o credentials=<file>`, then delete the file;
   - `rsync -<options> --stats --delete <mount_path>/ <destination>`;
   - `umount -R <mount_path>` and return rsync's exit code.
7. If `--snapshot` and not a dry run: `snapshot_create_cron` (see the snapshots research).
8. If sleep after and not a dry run: `sleep 3`, then `usb_standby`.
9. Exit status is 1 if any task or the standby failed. The snapshot step's result is not checked.

## Dry run

`sync_build_rsync_options` prepends `n` to the rsync short flags (`-nartzh`). A dry run skips snapshots and sleep. The "dry run + snapshot" and "all" menu options are therefore plain dry runs.

## rsync flags

Default `artzh` means archive, recursive, preserve times, compress, human-readable. `--stats` and `--delete` are always added: files removed at the source are removed on the backup.

## Schedules (`cron.sh`)

- One crontab entry per device, not per task. It runs `sync-to-usb.sh --yes --device <id> [--snapshot]`, appending output to `<config dir>/logs/<id>.log`.
- Each line ends with the tag `# nas-sync-device:<id>`, matched as an exact suffix (`cron_remove_lines`, `cron_get_device_line`). Other crontab lines are left alone.
- The crontab is the only record of schedules. Nothing is kept in `config.json`.
- `cron_validate_schedule` only checks for five fields.
- The schedule reads enabled tasks at fire time, so deleting or toggling a task needs no schedule change.
- `cron_set_device` requires `crontab`. `cron_remove_device` does nothing when `crontab` is missing, because device deletion calls it implicitly.
- Legacy per-task tags (`# nas-sync-task:<id>`) are swept only for a device's current tasks, only when its schedule is rewritten.
- Gotcha: `$(...)` strips trailing newlines, so splicing a new line onto the remaining crontab needs an explicit `$'\n'` (`cron_set_device`).
- The menu asks for a five-field schedule and whether to snapshot after the run (`menu_sync_schedule`, `prompt_cron_schedule_form`).

## History and logs

There is no run history. Cron output goes to one log file per device, appended without rotation. TUI runs print to the terminal only.

## Gotchas

- One shared `mount_path` means two runs at once would clash. Nothing locks against it.
- A failed task does not stop the others; failure is recorded in `failed` and returned at the end.
- `umount -R` after the run is not checked, and the run is not stopped on interrupt.
- A missing destination fails the task before the mount.
- Source passwords sit in `config.json` (mode 600) and briefly in a temp file.
