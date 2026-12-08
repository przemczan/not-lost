# 0006: The dataset scope

Disk › Files browses the whole disk as before, live and by snapshot name, and can also browse one dataset with that dataset's own snapshots. A dataset that doesn't have the snapshot being viewed points to the datasets below it that do, so a snapshot that only the child datasets hold can still be reached.

> Superseded in part by [devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md) and [snapshots 0006](../../snapshots/decisions/0006-snapshots-on-a-pool.md): one browse session per pool, and the whole-disk scope is the whole-pool scope.

This amends [0005](0005-encrypted-disks-and-snapshot-view.md) (the snapshot view across the pool). It follows [snapshots 0005](../../snapshots/decisions/0005-snapshots-per-dataset.md), where snapshots are taken and kept per dataset. Decided with the user on 7 December 2026.

## Context

The snapshot view started at the pool's root dataset and read each dataset's `.zfs/snapshot/<name>`. On the user's pool `external-backup`, sanoid's `autosnap_*` snapshots exist only on the children `backups`, `multimedia`, `music` and `pve`. Viewed by name, the root has no such snapshot, so the view showed an empty top level and no way down to the children that hold it. With snapshots now per dataset, more names exist on some datasets and not on others.

## Options weighed

- Keep only the whole-disk view and show child datasets under a root that lacks the snapshot.
- Add a dataset scope, with the dataset's own snapshots, next to the whole-disk view.
- Replace the whole-disk view with the dataset scope.

## Decision

- Disk › Files has a **scope**: **Whole disk**, or **a dataset**. Whole disk is the default and works as before: the root dataset at the top, live or in a snapshot chosen by name.
- **Whole disk, snapshot view:** the View menu lists every name on the pool, Other names included, as the whole-disk snapshot list does. Each dataset shows its own `.zfs/snapshot/<name>`. A dataset without that name shows "Not in this snapshot", and lists the datasets below it that hold the name, each opening at its own path. That way a name held only by `backups` is reached from the root.
- **Dataset scope:** the user picks a dataset, and the tree starts at its mountpoint. Breadcrumbs start at the dataset's name. The View menu lists that dataset's own snapshots, Other ones included, newest first. In a snapshot view the root is `<mountpoint>/.zfs/snapshot/<name>`. A dataset below it shows its own snapshot of that name, or "Not in this snapshot" with the same list.
- Only mounted, unencrypted filesystems can be a browse scope. Volumes, unmounted datasets and datasets with `canmount=off` aren't offered. A dataset whose mountpoint isn't under its parent's can't be reached from the whole disk, as before, but it can be browsed as a dataset.
- Switching the scope opens its root in the live view, since snapshot names differ per dataset. In the whole-disk scope a dataset folder has **Browse dataset**, which switches to that dataset's scope. If the dataset holds the snapshot being viewed, it stays in that snapshot.
- Snapshots › Browse opens the scope the row came from: a whole-disk row opens the whole disk in that snapshot, a dataset row that dataset in that snapshot.
- One browse session per disk covers both scopes ([0002](0002-waking-leases-and-open-streams.md)). What it has read in a snapshot view is recorded per `dataset@name`, so Prune and Remove skip or refuse only those snapshots ([snapshots 0005](../../snapshots/decisions/0005-snapshots-per-dataset.md)).
- The scope is in the address: `/disks/:diskId/files?dataset=<full dataset name>&snapshot=<name>&path=<path>`. Without `dataset` it is the whole disk. `path` is relative to the scope's root.

### Shapes

- `GET /api/disks/:diskId/files` and `/files/download` take an optional `dataset`, the full ZFS name. 404 `dataset-not-found` for a dataset not on the pool; 409 `not-browsable` for a volume or an unmounted dataset; 404 `snapshot-not-found` when neither the dataset nor any dataset below it has that snapshot.
- `fileListingPage` gains `scope: { dataset: string | null }`, and `inSnapshotBelow: { dataset, path }[]`. That list is filled only when `notInSnapshot` is true: the datasets below this one that hold the snapshot, each with its path in the scope.
- `downloadFileUrl` takes `dataset` too.
- The helper's `files.*` take `dataset` instead of `pool` ([helper-spec](../../platform/helper-spec.md#files)). The whole disk passes the root dataset.

## Consequences

- sanoid's snapshots on child datasets can be browsed, from the whole disk or from their dataset.
- The View menu of the whole disk can be long on a pool with many Other names. The dataset scope is the short list.
- A link to a file in a dataset scope keeps working only while that dataset keeps its name.
