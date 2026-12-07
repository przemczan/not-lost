# 0004: rsync options and deletion

rsync options are fixed except for per-job deletion (default on) and exclude patterns. The helper refuses to delete when the source is empty or not mounted. A dry run is chosen per start.

## Context

`nas-sync` builds `-artzh --stats --delete` from a global option string and always deletes on the target (see [research](../research/nas-sync.md)). The root helper only runs allow-listed operations with typed arguments ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)), so free-text flags would defeat it.

## Options weighed

- Options: fixed base with a few typed job options; free-text flags; all fixed.
- Deletion: per-job toggle default on with a guard; toggle default off; always on.
- Dry run and sleep: per-start dry run and a per-disk sleep setting; per-run sleep choice; never automatic sleep.

## Decision

- Fixed base: archive, stats, partial, and progress and itemized output. Compression is not used on a LAN mount. There is no `-h`: `--stats` prints exact bytes, which the run summary stores ([0006](0006-run-history-and-logs.md)), and the UI formats sizes.
- The share is mounted read-only (`mount.cifs <unc> <mount point> -o ro`, plus `domain=` when the job has one). The credentials reach `mount.cifs` through its `USER` and `PASSWD` environment variables, never argv, a file or a log ([platform 0003](../../platform/decisions/0003-runtime-and-root-access.md)).
- Partial files wait in `.rsync-partial` beside the file, never in its place: plain `--partial` would put an interrupted copy over the last whole copy on the disk. A relative partial folder is excluded from transfer and deletion by rsync itself.
- The rsync argv is exactly: `rsync -a --partial-dir=.rsync-partial --stats --info=progress2 --out-format='%i %n' [--delete] [--dry-run] --exclude=<pattern>… -- <mount point>/ <destination>`. Each exclude is one `--exclude=` element, and `--` ends the options before the paths.
- A job may set only: **mirror** (delete files on the disk that are gone from the share; on by default) and a list of exclude patterns. Bandwidth limit is not in v1.
- Guard: the helper refuses to run with deletion when the share mount failed or the source is empty, and the run fails with that reason. The empty-source check is narrow: mirror is on and the source folder has no entries, refused as `NotAllowed` with the reason `source-empty` ([helper-spec](../../platform/helper-spec.md)). A dry run with mirror on is refused too, so the user sees the problem before a real run.
- Every mirror run that isn't a dry run and deleted at least one file writes one `mirror-delete` audit entry ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)), whatever its status. Its detail is a sentence naming the job, the run, the number of files deleted and the first 100 deleted paths, in the order rsync reported them.
- A dry run is a manual start option. It changes nothing on the disk, shows counts including the files that would be deleted, and takes no snapshot. It wakes the disk only because the pool must be imported to compare.
- Sleep is not a run option; it is the disk's setting ([devices 0002](../../devices/decisions/0002-wake-readiness-and-sleep.md)). A manual run has a "keep awake" tick.
- A snapshot after a run is taken by the app after a successful run ([snapshots 0001](../../snapshots/decisions/0001-engine-creation-and-naming.md)); a dry run takes none.

## Consequences

- The helper's rsync operation has a small typed argument set (mount point, destination, mirror, exclude patterns, dry run) that it validates.
- A user cannot add arbitrary rsync flags.
- Snapshots protect against a mirrored deletion that was a mistake.
