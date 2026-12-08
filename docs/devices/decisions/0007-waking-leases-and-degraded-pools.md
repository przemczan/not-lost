# 0007: Waking, leases and degraded pools

A Disk is what powers up and down; a Pool is what is woken, used and leased. Waking a Pool wakes each of its Disks and imports the Pool. Leases and the run queue are per Pool, and a lease on a Pool keeps each of its Disks awake; a Disk sleeps only when no Pool on it is leased. A Mirror Pool with one Disk missing imports degraded and keeps working, flagged on the Pool, unless the Disk that is present is the one that missed changes. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes in part [0002](0002-wake-readiness-and-sleep.md) (wake and sleep of "the disk and its pool"), [0003](0003-pool-import.md) (the disk's pool and its problem), [0004](0004-operation-queue-and-leases.md) (one queue and leases per disk) and [0005](0005-disk-health.md) (when a read may run). It follows [0006](0006-disks-pools-and-partitions.md), where Disks and Pools become separate records. Browsing's per-disk session in [browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md) and [browse 0006](../../browse/decisions/0006-dataset-scope.md) becomes per Pool here.

## Context

[0002](0002-wake-readiness-and-sleep.md) wakes a disk by binding it, waiting until its one pool is importable and importing it, and sleeps it by exporting the pool and powering the disk down. [0004](0004-operation-queue-and-leases.md) keeps one operation queue and one set of leases per disk. With several Pools on one Disk and one Pool on two Disks ([0006](0006-disks-pools-and-partitions.md)), power is still per Disk, but what runs and browses use is a Pool. A Mirror Pool can lose a Disk (unplugged, broken, on a shelf) and ZFS can still import it from the other.

## Options weighed

- What is woken and leased: the Disk, with all its Pools; the Pool, waking its Disks; the set of Disks that share any Pool, as one unit.
- Run queue: one per Pool; one per Disk, a Mirror's run holding both Disks' queues.
- Other Pools on a Disk being woken: import them too; leave them until asked.
- Mirror with a missing Disk: refuse to import; import degraded and go on; import degraded only by hand.
- A Mirror Disk that comes back alone after missing changes: import it; refuse until the other Disk is there.
- A resilver in progress: let the Pool sleep, resuming later; keep it awake until done.

## Decision

### What wakes and sleeps

- A **Disk** is what powers up and down: bind, spin down and unbind act on a Disk, and its power state is asleep or awake.
- A **Pool** is what is woken for use: imported and mounted, or exported. A Pool is ready only when it is imported, and each of its Disks that is present is awake. The Pool is the unit, not the Disk or a set of Disks, because a run or a browse needs one Pool, and waking a Disk's other Pools or a whole set of Disks would spin up more than that.
- **Wake a Pool**: find each of its Disks by fingerprint ([0006](0006-disks-pools-and-partitions.md)), bind each one that isn't bound, then poll every 2 s until the Pool's GUID is listed by `zpool import` ([0002](0002-wake-readiness-and-sleep.md)), check its members ([0006](0006-disks-pools-and-partitions.md)), import it ([0003](0003-pool-import.md)) and mount its datasets as [0002](0002-wake-readiness-and-sleep.md) says. Only that Pool is imported. Other Pools on the same Disks stay as they were, so a run on one Partition's Pool doesn't import the others.
- **Readiness of a Mirror**: the poll waits until both members are listed, up to the same 90 s. If one member's Disk isn't present at all (not found by fingerprint), it doesn't wait for it: once the present member is listed, the Pool imports degraded, below. At 90 s, a Pool listed with one member imports degraded; a Pool not listed fails with "not ready", as now.
- **Sleep a Disk**: export each imported Pool that has a member on the Disk, then unmount, spin down and unbind as [0002](0002-wake-readiness-and-sleep.md) says. Exporting a Mirror Pool on its way makes its other Disk free to sleep too, if no other leased Pool holds it.
- **Automatic sleep**: when a Pool's last lease ends, each of its Disks whose "Sleep when the queue is empty" setting is on, and that no leased Pool holds, sleeps. A Pool that ends its lease on a Disk still held by another Pool stays imported until that Disk sleeps. The "keep awake" tick of a manual run applies to each of the run's Pool's Disks for that wake cycle, as in [0002](0002-wake-readiness-and-sleep.md).
- **By hand**: **Wake** on a Pool wakes that Pool. **Wake** on a Disk wakes each of its Pools that can be woken. **Sleep** on a Pool exports it and then sleeps each of its Disks that no other leased Pool holds. **Sleep** on a Disk sleeps the Disk and so exports each of its Pools. A manual sleep is refused while any Pool it would export has a run, and asks to end browsing first, as in [0004](0004-operation-queue-and-leases.md).
- The settings "Sleep when the queue is empty" and "Spin the disk down when it sleeps" stay on the Disk, since they are about its power.

### Leases and the operation queue

- **Leases are per Pool**: `run`, `browse`, `hand` and `restart` hold a Pool, with the same rules and the same 10 minutes as [0004](0004-operation-queue-and-leases.md). A lease on a Pool holds each of its Disks awake. A Disk sleeps only when no Pool with a member on it holds a lease.
- A new kind, `upkeep`, is held by the server while ZFS resilvers the Pool, and ends when the resilver does. A Pool doesn't sleep while ZFS is copying a returned Mirror Disk back into step, so a run of short wakes can't keep it degraded for weeks. The later "Show pool status, scrub, export and import a pool" Task uses the same kind for a scrub.
- Every place [0004](0004-operation-queue-and-leases.md) and the snapshots decisions take a disk id now take a Pool id: `leases.touchHand(poolId)`, `requireAwake(poolId)`, the Snapshots module's queue.
- **Two queues**: each **Pool** has an operation queue for import, export, mount and unmount; the Snapshots module's queue is per Pool too. Each **Disk** has one for bind, spin down, unbind and its Health read. A Pool operation that needs its Disks (wake, sleep) takes their queues in a fixed order, by Disk id, so two Pools sharing Disks can't each wait on the other.
- **Run queue per Pool**: runs of one Pool go one at a time ([sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md)). Runs of two Pools on the same Disk may run at the same time. That is correct but competes for one disk's heads; a queue per Disk would need a Mirror's run to hold two queues and would stall a Pool behind an unrelated one. It can be revisited if real runs show the cost.
- After a restart, the first presence pass gives each imported Pool a `restart` lease, and Sync re-acquires `run` leases for its stored runs on their Pools, as in [0004](0004-operation-queue-and-leases.md).
- The helper refuses a second mutating operation on the same Pool, and on the same Disk, as a second line of defence.

### Health

- A Disk's Health read ([0005](0005-disk-health.md)) runs through the Disk's queue, after each wake of the Disk and hourly while it stays awake, only while at least one of its Pools is imported, so it never wakes a Disk and never races its sleep. Health stays per Disk.

### A Mirror Pool with a Disk missing

- A Mirror Pool whose other Disk isn't there, or doesn't come ready in 90 s, imports **degraded** from the Disk that is. It works as usual: runs, snapshots and browsing go ahead, since every block is on the Disk that is present.
- The Pool gets the problem `pool-degraded`: "Mirrored on <Disk A> and <Disk B>, but <Disk B> is missing. Your data has only one copy until it is back." It shows on the Pool, on its Disks and on the Overview until both Disks are back in step. A run on a degraded Pool succeeds; the Pool's problem, not the run, carries the warning. The missing Disk's own Health is left as last read.
- The pool member that was missing gets `missing_since`, stored when the Pool is imported without it ([0006](0006-disks-pools-and-partitions.md)).
- **Back again**: the next wake with both Disks present imports the Pool whole. ZFS resilvers the returned Disk by itself; the Pool shows "Resilvering" with its progress and holds the `upkeep` lease. When the resilver ends, `missing_since` and `pool-degraded` are cleared.
- **The stale Disk alone**: a wake where only the member with `missing_since` is present refuses to import, with the problem `stale-mirror-disk`: "<Disk B> missed the changes made while it was away. Connect <Disk A> to wake this pool." Importing it alone would show old data, and writing to it would split the Mirror into two different histories. Releasing this by hand, to read an older copy, was left open here; [0012](0012-opening-a-stale-mirror-disk-read-only.md) decides it: the Pool is opened read-only, and a normal wake still refuses.
- **Incomplete**: a Mirror Pool with a member on no added Disk ([0006](0006-disks-pools-and-partitions.md)) isn't woken; runs fail with `pool-incomplete` until the other Disk is added.
- **Other disk is lost**: on a `pool-incomplete` Mirror whose other side was never added, the alert offers **Add a new mirror disk**. The user chose a confirm: "<pool>'s other disk is lost", warning that anything newer on that disk is gone. Confirming sets `missing_since` on the member with no Disk, turns `pool-incomplete` into `pool-degraded` and writes the audit entry `mirror-disk-lost`; no host command runs. The Pool then wakes degraded from the added Disk, and Replace fills the missing side. The case where only the out-of-date side is plugged in (`stale-mirror-disk`) is decided in [0012](0012-opening-a-stale-mirror-disk-read-only.md).

## Consequences

- A run on one Pool wakes only the Disks that Pool sits on, and imports only that Pool.
- A Disk shared by two Pools stays awake while either is used; a Mirror's two Disks wake and sleep together.
- Losing one Disk of a Mirror doesn't stop backups, and the user is told plainly that only one copy is left.
- A Mirror Disk brought back alone after missing changes is never used on its own by accident.
- The wake and sleep steps and progress shown in the UI are per Pool for import and mount, and per Disk for powering on and down. Their screens are for the "Design the storage management screens" Task.
