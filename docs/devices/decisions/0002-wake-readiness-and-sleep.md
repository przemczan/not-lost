# 0002: Wake, readiness and sleep

Wake binds the disk and polls every 2 s until its pool is importable, for up to 90 s. Sleep exports the pool and unbinds the disk when no run or browse holds it; a per-disk setting sleeps it when the queue is empty.

## Context

`nas-sync` binds, waits a fixed 15 s, imports, and on standby unmounts datasets, exports and unbinds without checking the unbind ([research](../research/nas-sync.md)).

## Options weighed

- Readiness: poll until importable; fixed 15 s; poll with a per-disk timeout.
- Sleep after work: per-disk setting; per-run choice; never automatic.

## Decision

- Wake: find the disk ([0001](0001-adding-and-recognising-disks.md)), bind it if it is not bound, then poll every 2 s until its pool is listed as importable: its GUID appears in the output of `zpool import`. After 90 s the wake fails with "disk not ready" and the queued runs fail with that reason. Both numbers are fixed defaults. Then import ([0003](0003-pool-import.md)) and mount the disk's own pool only.
- Sleep: unmount the pool's datasets, export the pool, unbind the disk, and check each step. If the export fails, the disk is not unbound and the error is shown on the disk.
- Mounting: only datasets with `canmount=on` and `mounted=no` are mounted. Encrypted ones are skipped; they are locked ([browse 0005](../../browse/decisions/0005-encrypted-disks-and-snapshot-view.md)).
- A failed wake leaves the disk bound, and the problem is stored on the disk.
- A disk that is bound but whose pool is not imported shows Awake with "pool not imported". The server never unbinds it by itself.
- Each disk has a setting "sleep when the queue is empty", on by default. A manual run has a "keep awake" tick that overrides it: if a run with that tick has released its lease since the last wake, the automatic sleep is skipped for that wake cycle. A new wake starts a new cycle. A manual sleep ignores the tick.
- Wake and sleep by hand from the UI follow [0004](0004-operation-queue-and-leases.md); their screens are the prototype's.

## Consequences

- Fast disks start sooner and slow disks are not cut off at 15 s.
- A disk that fails to export stays awake until the user acts.
