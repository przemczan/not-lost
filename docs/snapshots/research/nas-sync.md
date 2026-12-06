# nas-sync: snapshots

How the reference Bash tool creates, lists and removes ZFS snapshots. Read it before designing snapshot management. It describes `nas-sync`; it is not a design to copy.

Sources: `nas-sync/lib/snapshot.sh`, `menu_snapshots` and `menu_sync_run` in `nas-sync/nas-sync`, `snapshot_create_cron` call in `nas-sync/lib/sync.sh`.

## Operations

| Function               | Host command                                                        |
| ---------------------- | ------------------------------------------------------------------- |
| `snapshot_list_text`   | `zfs list -t snapshot -o name,creation,used -r <pool>` (plain text) |
| `snapshot_remove`      | `zfs destroy <dataset@snapshot>`                                    |
| `snapshot_create_cron` | `TZ=UTC /usr/sbin/sanoid --cron`                                    |

- The remove menu lists names with `zfs list -H -t snapshot -o name -r <pool>`, shows a checklist, asks for one confirmation, then destroys each selected snapshot and reports OK or FAIL per snapshot.
- Checklist results are parsed with `eval "arr=($selected)"` because dialog quotes the tags.

## Creation and retention

nas-sync never names or creates a snapshot itself. It delegates to `sanoid --cron`, which snapshots every dataset its own config says to and prunes old ones. The retention policy lives in sanoid's config, outside nas-sync and outside the repo. nas-sync does not read or write that config.

`TZ=UTC` makes sanoid name snapshots in UTC.

When it runs:

- manually from the snapshots menu ("Create snapshots (sanoid)"), after a confirmation;
- after a sync run when `--snapshot` or `SYNC_SNAPSHOT=true` is set and the run is not a dry run (`sync_run_tasks`).

Because sanoid works on the whole system, it snapshots every dataset in its config, not only the device's pool. The menu's pool name is not passed to it.

## Gotchas

- `snapshot_create_cron` returns the status of its trailing `log_info`, not sanoid's, so it always reports success. Callers (`sync_run_tasks`, the menu) cannot see a sanoid failure.
- Snapshot removal is irreversible and takes no `-r` or hold into account; a snapshot with a hold or clone fails to destroy.
- The listing is text for a dialog box. There is no structured output, size formatting or sorting.
- The `used` column is the space unique to that snapshot, not its size.
- Snapshots are tied to the pool being imported; they are not visible while the device sleeps.
