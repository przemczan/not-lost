# Devices

USB disks, their partitions and the ZFS pools on them: identity, power, pool import and export. Read it for the domain's decisions and open questions.

## Links

- [Spec](spec.md)
- [Research: nas-sync](research/nas-sync.md)

## Decisions

- [0001: Adding and recognising disks](decisions/0001-adding-and-recognising-disks.md). Superseded in part by 0006.
- [0002: Wake, readiness and sleep](decisions/0002-wake-readiness-and-sleep.md). Superseded in part by 0007.
- [0003: Pool import](decisions/0003-pool-import.md). Superseded in part by 0007.
- [0004: Operation queue and leases](decisions/0004-operation-queue-and-leases.md). Superseded in part by 0007.
- [0005: Disk health](decisions/0005-disk-health.md). Superseded in part by 0007.
- [0006: Disks, pools and partitions](decisions/0006-disks-pools-and-partitions.md): disk and pool as separate records linked many-to-many; several pools per disk, a pool mirrored on two disks; the terms; recognition; migration of stored data.
- [0007: Waking, leases and degraded pools](decisions/0007-waking-leases-and-degraded-pools.md): a pool is woken and leased, a disk powers down when no pool on it is leased; a mirror with a disk missing works degraded.
- [0008: Creating, renaming and destroying datasets](decisions/0008-datasets-create-rename-destroy.md): create takes a name only; rename and destroy warn about sync jobs, which keep their folder, and move or delete retention; destroy needs a typed confirmation and is audit-logged.
- [0009: Dataset properties](decisions/0009-dataset-properties.md): compression, quota, reservation, mountpoint, read-only and access time; no confirmation and no audit entry; mountpoint and read-only changes are refused during a run, a mountpoint change also while browsing; jobs keep their folder.
- [0010: Zvols](decisions/0010-zvols.md): create thin or thick with a whole-MiB size, grow, shrink, rename and destroy; shrink and destroy need a typed confirmation and are audit-logged; a zvol with holders or a mount is refused; rename goes through `dataset.rename`, destroy through `zvol.destroy` only.
- [0011: Destroying a pool](decisions/0011-destroying-a-pool.md): an added Pool is destroyed from Pool › Settings with a typed confirmation and an audit entry, only while it is imported, with no sync jobs and no queued or running run; its runs are kept without the Pool; a Disk left with no Pool is forgotten, so Prepare a disk can use it again.
- [0012: Opening a stale mirror disk read-only](decisions/0012-opening-a-stale-mirror-disk-read-only.md): a Mirror Pool whose only present Disk missed changes is imported with `readonly=on`, never forced, to browse and download the older copy; writes are refused with `read-only` until it is exported; **Close and wake** when the other Disk is back.
- [0013: Removing a disk](decisions/0013-removing-a-disk.md): a Disk is removed from Disk › Settings after a plain confirmation and with an audit entry; its Pools only on it leave NotLost and stay on the disk, a Mirror with its other side on another Disk stays degraded; refused while a job, run, scrub, resilver or read-only Pool is in the way; a sleeping or unplugged Disk needs no host command.

Browse sessions follow [browse 0002](../browse/decisions/0002-waking-leases-and-open-streams.md): browsing never wakes a pool.

Root access for sysfs, `zpool` and `zfs` is decided in [platform 0003](../platform/decisions/0003-runtime-and-root-access.md), and where disks and pools are stored in [platform 0010](../platform/decisions/0010-persistence.md) and [0006](decisions/0006-disks-pools-and-partitions.md).

## Open questions

Each question names the decision Task expected to settle it, or says it is deferred.

1. Closed: more than one pool per disk, and a pool on two disks, are decided in [0006](decisions/0006-disks-pools-and-partitions.md) and [0007](decisions/0007-waking-leases-and-degraded-pools.md).
   Waking and sleeping a disk by hand, and the screens for it, are decided in the [v1 screen map](../design/screens.md#disk--overview); the screens for pools are for the "Design the storage management screens" Task.
