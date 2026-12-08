# 0011: Destroying a pool

A Pool NotLost has added can be destroyed from Pool › Settings, with a typed confirmation and an audit entry. It must be imported and have no sync jobs and no queued or running runs. Its run history is kept, without the Pool. A Disk left with no Pool is forgotten, so Prepare a disk can use it again. Decided for the Manage disk Initiative on 8 December 2026.

It uses `pool.destroy` and the guards of [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md), and changes the runs of [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md), whose `pool_id` may now be null. Back out in Prepare a disk keeps its own rule ([0006](0006-disks-pools-and-partitions.md)): it destroys only the pools its preparation created, which have no Pool yet. The screen is in [screens.md](../../design/screens.md#pool--settings).

This closes gap (a) the "Design the storage management screens" Task raised: what happens to a Disk's record and its sync jobs when its last Pool is destroyed.

## Context

Until now only Prepare a disk destroyed a pool, and only one its own preparation had just created. The screen map already had a **Destroy pool** card on Pool › Settings, disabled while the Pool has sync jobs, but nothing said what happens to the Pool's runs, its retention or its Disks.

A Pool has jobs, runs and retention in the database, and its Disks are stored records. A stored Disk can't be wiped again ([platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md)), and v1 has no Remove disk (until [0013](0013-removing-a-disk.md)). A Disk left with no Pool would then be stuck: NotLost would manage it but couldn't use it or prepare it again.

## Options considered

- A Disk left with no Pool: keep it as an added Disk with no Pool; forget it. Forgotten, because a stored Disk can't be wiped again and there is no Remove disk (until [0013](0013-removing-a-disk.md)), so a kept Disk could never be used again.
- Runs: delete the Pool's run history; refuse the destroy while the Pool has history; keep the runs with no Pool. Kept, as [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md) already says a run outlives its Pool and copies the names it needs.
- Sync jobs: delete them with the Pool; refuse the destroy while the Pool has any. Refused, so a job is never lost or orphaned by a destroy.
- A sleeping Pool: wake it as part of the destroy; require it imported. Required, so the destroy is one step and the preview shows what is on the disk now.

## Decision

### Where

- Pool › Settings has a **Destroy pool** card with a danger border for a Pool that is added. **Destroy pool…** opens the typed confirmation dialog for `pool.destroy`; the phrase is the Pool's name.
- `confirmation.issue` for `pool.destroy` takes one of NotLost's Pools while it is imported (`409 asleep` otherwise), as well as a pool a preparation created. The server's old `not-created-here` refusal of a stored Pool in the confirmation route is gone. Prepare's own destroy route still answers `not-created-here` for a pool its preparation didn't create.

### Refusals

Checked in this order, before any host command, and again on the Pool's queue:

1. **Imported:** a Pool that isn't imported is refused with `asleep`. The card is disabled with "Wake the pool to destroy it" and a **Wake pool** button. A `pool-incomplete` Pool is never imported, so it can't be destroyed.
2. **Sync jobs:** a Pool with sync jobs is refused with `has-jobs`. The card says "Delete or move its N sync jobs first", linking to the Pool's Sync jobs. Jobs are never deleted or orphaned by a destroy.
3. **Runs:** a Pool with a queued or running run is refused with `run-active`.

A refused request writes no audit entry.

### Before the destroy

- Browse sessions on the Pool end.
- Its `hand`, `restart`, `browse` and `upkeep` leases end, quietly, so its Disks aren't put to sleep in the middle of the destroy.

### What goes and what stays

- The helper runs `zpool destroy <pool>`, never `-f`. Snapshots, datasets and zvols go with the pool on the disk.
- The database changes only after the helper succeeds. A failed destroy keeps every row, and the Pool gets the `failed` problem with the host's message.
- On success the Pool's row goes, and its retention with it by cascade.
- **Runs are kept.** `sync_runs.pool_id` is nullable, `ON DELETE SET NULL` (migration `0013_runs_outlive_pool`). A run keeps its `pool_name` and `disk_label`, so History and the Run page still say where it went, without a link to the Pool.

### The Disks

- A Disk left with no Pool is **forgotten**: its `disks` and `disk_health` rows are deleted. It is a USB disk that isn't added again, so Prepare a disk can wipe and use it. It is left awake and bound. The server sends `disk.removed` with its id on the disk events stream (`GET /api/disks/events`).
- The same rule holds for any later operation that leaves a Disk with no Pool.
- A Disk that still holds other Pools stays as it is and sleeps as its setting says, as after an export. Its freed Partition isn't offered for a new Pool. _Superseded in part by [platform 0017](../../platform/decisions/0017-adding-a-pool-to-an-added-disk.md): Add a pool offers the freed Partition, and clears the destroyed pool's label after a typed confirmation of its name._
- **Mirror:** both Disks follow these rules. A degraded Mirror can be destroyed: the helper's pool-target rule allows a missing member whose vdev GUID is stored.

### Audit

- One `pool-destroy` entry, on success or failure, written only when the helper ran the host command; `CommandFailed` and `TimedOut` count as ran.
- It names the Pool and its first Disk. The detail holds the stored facts the preview showed (name, GUID, layout, size and used), the Disks' labels, the Disks forgotten and the confirmation id, and on failure the host's message.

### API

The Pool's detail carries `destroy {blocked, jobCount, disksForgotten}`: the first refusal that holds now (null when none), the count of its sync jobs and the Disks a destroy would forget, for the card.

`POST /api/pools/:poolId/destroy {confirmation}`:

- `200 {disksForgotten}`, each Disk forgotten by id and label;
- `404 not-found`;
- `409` `asleep`, `has-jobs` or `run-active`, a target or confirmation reason, or busy;
- `502 destroy-failed`, with the host's message;
- `503 helper-unavailable`.

## Consequences

- A Disk whose only Pool is destroyed can be prepared again at once, without unplugging it.
- History never loses a run. A run whose Pool is gone shows its Pool and Disk names as text.
- Before destroying a Pool the user deletes or moves its jobs, and waits for or cancels its runs.

## Out of scope

- Remove disk, for a Disk that still holds Pools: see [0013](0013-removing-a-disk.md).
- A new Pool on a freed Partition of an added Disk. _Superseded in part by [platform 0017](../../platform/decisions/0017-adding-a-pool-to-an-added-disk.md), which adds it as Add a pool._
- Destroying a Pool that isn't imported, and `zpool destroy -f`.
- Undo (`zpool import -D`).
