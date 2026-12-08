# 0009: Dataset properties

A dataset's compression, quota, reservation, mountpoint, read-only and access time can be changed in the Properties drawer. A change has no confirmation and no audit entry. A mountpoint or read-only change is refused during a run, and a mountpoint change while the Pool is browsed, unless the request ends browsing. Sync jobs are never rewritten. Decided for the Manage disk Initiative on 8 December 2026.

This closes what [0008](0008-datasets-create-rename-destroy.md) left for later: properties. It uses the file-system port of [platform 0015](../../platform/decisions/0015-file-system-port.md) and the guards of [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md), and it keeps jobs as [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md) decided. The screen is in [screens.md](../../design/screens.md#pool--datasets).

## Context

A mountpoint decides where a dataset's files appear. A sync job is a Pool and a folder from the root dataset's mountpoint, and a run, a browse session and `resolveJobTarget` all start from there. Read-only stops a run writing. Compression, quota, reservation and access time change how a dataset behaves, not where its files are, and none of them destroys data.

## Options weighed

- Confirmation for a property change: ask; don't, as platform 0016 says it destroys nothing.
- Audit entry for a property change: write one; write none. The helper's journal still records each request.
- A mountpoint change during a run or a browse session: allow; refuse; refuse unless the request ends browsing.
- Jobs after a mountpoint change: rewrite their folders; leave them and warn.
- `none` as the root dataset's mountpoint: allow; refuse.
- Properties on create: take them in the Create drawer; keep a name only. Pool defaults stay as they are.
- Inherit on quota and reservation: refuse; set `none`.
- Properties beyond the six: offer `recordsize`, `copies`, `canmount`; leave them out.

## Decision

### Which changes are guarded

- Compression, Quota, Reservation and Access time change **at any time**.
- **Read-only** is refused with `run-active` while a run uses the Pool.
- **Mountpoint** is refused with `run-active` while a run uses the Pool, and with `browse-open` while the Pool is browsed, unless the request ends browsing (`endBrowsing: true`). ZFS remounts the dataset and every dataset below it that inherits its mountpoint.
- In the helper, a mountpoint or read-only change is `Busy` while the pool is in use (`poolUse.isUsed`).
- There is **no typed confirmation and no audit entry**: [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md) says a property change destroys nothing. The helper's journal still records each request.

### Mountpoint

- The helper checks the new path, and that of every filesystem below that inherits it, against the Mountpoints rule and the mount-path check.
- The root dataset always keeps a mountpoint, because runs, whole-Pool browsing and `resolveJobTarget` start from it. `none` on the root is refused (`root-mountpoint`), and the drawer turns off its Not mounted box. Inherit on the root means `/<pool>`.
- A dataset with no mountpoint is not offered as a browse scope, as today.

### Sync jobs

- A job stays a Pool plus a folder from the root dataset's mountpoint and is **never rewritten** ([sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md)).
- On a mountpoint change the drawer lists the jobs copying into the dataset and says each keeps its folder. Below the root, the next run copies into a new folder at the old path; on the root dataset, the jobs' folders move with its mountpoint.
- When Read-only is turned on, the drawer lists those jobs and says their runs will fail.
- Queued runs are not changed either.

### Snapshots and retention

- They are untouched: both are keyed by dataset path.

### Compression

- The choices are Off, `lz4`, `zstd`, `gzip`, `zle` and `lzjb`.
- A value read outside this list (`on`, `gzip-9`, `zstd-fast`) is shown as it is and kept unless changed.

### Quota and reservation

- ZFS can't inherit `quota` or `reservation` (`zfs inherit quota` fails), so Inherit on those sets `none`. Their source is only "Set here" or "Default".

### Create

- Pool defaults on create stay as they are. [screens.md](../../design/screens.md#pool--datasets) shows them as text only (`lz4`, access time off); they are changed later in the root dataset's properties. `pool.create` keeps the adapter's defaults.

### Out of scope

- Properties on the Zvols tab belong to the "Create, resize and destroy zvols" Task. The drawer and the port already handle a Zvol.
- ZFS-only properties (`recordsize`, `copies`, `canmount`) are not offered. They would go on `ZfsPort`.

## Consequences

- A property change is quick and has no dialog beyond the drawer's own warnings.
- A mountpoint change can leave a job pointing at a folder that is no longer its dataset. The job still runs, and the user was told so first.
- Turning Read-only on makes the runs of the jobs under it fail until it is turned off. The user was told so first.
- A user with the Pool open in Files has to agree to be sent out before a mountpoint change goes ahead.
- The root dataset can't be left without a mountpoint, so a Pool always has a place for runs and browsing to start from.
- A value ZFS reports that the drawer doesn't list is never changed by accident.
