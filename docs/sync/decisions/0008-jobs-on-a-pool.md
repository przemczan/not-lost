# 0008: Jobs on a pool

A sync job copies to a folder in a Pool, not on a Disk. Runs are queued per Pool. The dataset a run lands in is still worked out at run time from the folder. Existing jobs and runs move to their disk's Pool with nothing changed for the user. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes in part [0001](0001-sync-job-and-terms.md) (a job on one disk, the overlap rule per disk, the term **Disk** as "a USB disk with one pool"), [0003](0003-runs-queue-and-overlap.md) (a queue per disk) and [0007](0007-nas-sync-import.md) (what an imported device becomes). It follows [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md), where a Disk may hold several Pools and a Pool may sit on two Disks, and [devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md), where leases and queues are per Pool.

## Context

A job has had a disk and a destination folder "in the disk's pool" ([0001](0001-sync-job-and-terms.md)), stored as `sync_jobs.disk_id`. With several Pools per Disk that no longer says where the files go, and with a Mirror Pool on two Disks no one Disk is the target.

## Options weighed

- What a job points at: a Pool and a folder from its root dataset; a Dataset by name and a folder inside it.
- Queue: per Pool; per Disk.

## Decision

- A job has a **Pool** and a destination folder, a relative path from the Pool's root dataset, as before. The form picks a Pool; a Pool is shown with its Disks, such as "`external-backup` on Backup A".
- The dataset a run copies into is still worked out at run time, as the deepest mounted dataset holding the folder ([snapshots 0005](../../snapshots/decisions/0005-snapshots-per-dataset.md)). A Pool and a folder keep working while datasets are created or remounted under it. Pointing a job at a Dataset by name was weighed; it would break on a rename without helping today's jobs, so what a renamed or destroyed dataset does to a job is left to the "Create, rename and destroy datasets" Task.
- The **Pool** field: a Pool NotLost knows. Destinations can't overlap on one **Pool** (`destination-overlaps`), with the same rule as [0001](0001-sync-job-and-terms.md). Jobs on different Pools of one Disk never overlap, as their files are in different pools.
- Runs of one Pool go through the Pool's queue one at a time, in queued order; the Pool wakes when its queue gets its first run, and its Disks sleep as [devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md) says. Runs of different Pools may run at the same time, on one Disk too. The queue is the `sync_runs` rows of the Pool (`pool_id`).
- A run copies the Pool's name and its Disks' labels when it is queued, so History still names where a run went after the Pool is gone. When a Pool is destroyed its runs' `pool_id` becomes null ([devices 0011](../../devices/decisions/0011-destroying-a-pool.md)).
- The job list and the schedule view gain a `poolId` filter. Their `diskId` filter stays, for the Disk's page, and lists the jobs of each Pool on that Disk, so a Mirror Pool's job shows under both of its Disks. How the timeline draws its lanes, per Disk or per Pool, is for the "Design the storage management screens" Task.
- **Moving nas-sync config over** ([0007](0007-nas-sync-import.md)): each imported device becomes a Disk with one Pool, and its jobs land on that Pool.
- **Migration**: each job and run moves from its disk to the one Pool the migration gives that disk ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)). Names, folders, schedules, the catch-up baseline, queued runs and History are unchanged.

## Consequences

- A job's place is a Pool, wherever that Pool's Disks are; a job on a Mirror Pool keeps running while one of its Disks is missing.
- A Disk with two Pools may run two jobs at once, one per Pool.
- The [glossary](../glossary.md) gains **Pool** and says a job copies to a folder in a Pool.
