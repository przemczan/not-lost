# 0002: Wake, readiness and sleep

Wake binds the disk and polls every 2 s until its pool is importable, for up to 90 s. Sleep exports the pool, spins the disk down and unbinds it when no run or browse holds it; a per-disk setting sleeps it when the queue is empty.

> Superseded in part by [0007](0007-waking-leases-and-degraded-pools.md): a pool is what is woken (each of its disks bound, then the pool imported), and a disk sleeps only when no pool on it is leased, exporting each pool on it first; a mirror pool with a disk missing imports degraded.

## Context

`nas-sync` binds, waits a fixed 15 s, imports, and on standby unmounts datasets, exports and unbinds without checking the unbind ([research](../research/nas-sync.md)).

## Options weighed

- Readiness: poll until importable; fixed 15 s; poll with a per-disk timeout.
- Sleep after work: per-disk setting; per-run choice; never automatic.

## Decision

- Wake: find the disk ([0001](0001-adding-and-recognising-disks.md)), bind it if it is not bound, then poll every 2 s until its pool is listed as importable: its GUID appears in the output of `zpool import`. After 90 s the wake fails with "disk not ready" and the queued runs fail with that reason. Both numbers are fixed defaults. Then import ([0003](0003-pool-import.md)) and mount the disk's own pool only.
- Sleep: unmount the pool's datasets, export the pool, spin the disk down, unbind the disk, and check each step. The steps are `unmounting`, `exporting`, `spinning-down` and `powering-down`. If the export fails, the disk is not unbound and the error is shown on the disk.
- Spin-down: the helper runs `hdparm -y` on the disk's block devices (`usb.spinDown`) so the platters stop before the port loses power. Each disk has a setting "Spin the disk down when it sleeps", on by default; when it is off the step is skipped.
- If the spin-down fails (the helper being unreachable is not one of these), the disk is still unbound. It gets the problem `may-be-spinning`: "The disk is asleep but may still be spinning: <reason>". A sleep that succeeds in full clears it.
- Mounting: only datasets with `canmount=on` and `mounted=no` are mounted. Encrypted ones are skipped; they are locked ([browse 0005](../../browse/decisions/0005-encrypted-disks-and-snapshot-view.md)).
- A failed wake leaves the disk bound, and the problem is stored on the disk.
- A disk that is bound but whose pool is not imported shows Awake with "pool not imported". The server never unbinds it by itself.
- Each disk has a setting "sleep when the queue is empty", on by default. A manual run has a "keep awake" tick that overrides it: if a run with that tick has released its lease since the last wake, the automatic sleep is skipped for that wake cycle. A new wake starts a new cycle. A manual sleep ignores the tick.
- Wake and sleep by hand from the UI follow [0004](0004-operation-queue-and-leases.md); their screens are the prototype's.

## Consequences

- Fast disks start sooner and slow disks are not cut off at 15 s.
- A disk that fails to export stays awake until the user acts.
