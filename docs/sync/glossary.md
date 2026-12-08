# Sync glossary

The words the UI uses for sync, and the code uses the same ones. Other docs that still say "device" mean a **disk**.

- **Disk**: a USB backup disk the app manages, the physical thing. It holds one or more pools. Code: `Disk`, `diskId`. See [devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md).
- **Pool**: a ZFS pool on one disk, or mirrored on two, where jobs copy to. Code: `Pool`, `poolId`.
- **Sync job** (job): one SMB share, with an optional subfolder, copied to one folder in one pool. It has its own options and schedule. See [0001](decisions/0001-sync-job-and-terms.md) and [0008](decisions/0008-jobs-on-a-pool.md).
- **Share**: the SMB source of a job, with its credentials.
- **Run**: one execution of a job, started on demand or by its schedule. Its status is queued, running, succeeded, failed, cancelled or skipped.
- **Dry run**: a run started by hand that shows what would change and changes nothing.
- **Schedule**: when a job runs by itself: daily, weekly on chosen days, or monthly, at a time. See [0002](decisions/0002-schedules.md).
- **Queue**: the runs waiting for one pool. The pool wakes once for the queue, and its disks sleep when it is empty and no other pool holds them.
- **Wake / Sleep**: power a pool's disks up and import it, or export a disk's pools and power it down.
- **History**: the list of past runs with their summaries and logs. See [0006](decisions/0006-run-history-and-logs.md).
- **Mirror**: a job option that deletes files in the destination that are gone from the share. Not the same as a pool's **Mirror** layout ([devices 0006](../devices/decisions/0006-disks-pools-and-partitions.md)).
