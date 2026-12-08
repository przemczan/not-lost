# 0006: Disks, pools and partitions

A Disk and a Pool become separate things. A Disk is the physical USB disk; a Pool is a ZFS pool that sits on a whole Disk, on one Partition of a Disk, or on one Partition or whole Disk from each of two Disks as a mirror. A Disk may hold several Pools. Datasets and Zvols live in a Pool. Sync jobs, snapshots and browsing work on a Pool; power and Health stay on the Disk. Each stored disk becomes a Disk with one Pool, and nothing the user sees changes. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes the "one pool per disk" part of [0001](0001-adding-and-recognising-disks.md) and its `several-pools` refusal, and closes devices open question 1. Waking, sleeping, leases, the operation queue and a mirror Pool with a missing Disk are in [0007](0007-waking-leases-and-degraded-pools.md). What sync jobs and snapshots target is in [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md) and [snapshots 0006](../../snapshots/decisions/0006-snapshots-on-a-pool.md).

## Context

Since [0001](0001-adding-and-recognising-disks.md) a disk has exactly one pool, and the `disks` row holds both: the USB fingerprint and port, and the pool's name, GUID, space and retention policy ([platform 0010](../../platform/decisions/0010-persistence.md)). Wake, sleep, the operation queue, leases, Health, sync jobs (`sync_jobs.disk_id`), runs (`sync_runs.disk_id`), dataset retention (`dataset_retention.disk_id`) and the audit log all hang off the disk.

The Manage disk Initiative lets one USB disk be partitioned and hold one pool per partition, and lets one pool span two disks as a mirror. A disk can then hold several pools, and a pool several disks.

## Options weighed

- Model: keep one record and add a "pool" list to it; a Disk and a Pool as two records linked many-to-many; a Pool as the only record, with its disks as a list on it.
- Partitions: stored records of their own; read from the host while the Disk is awake, with only the Pool's link to its Partition stored.
- Layouts NotLost manages: a Pool on one device and a two-way mirror; any ZFS layout (raidz, stripes, wider mirrors).
- Adding a disk that holds several pools: add all its pools; let the user tick which pools to add.
- What a sync job points at: a Pool and a folder from its root, the dataset worked out at run time (as now); a Dataset by name.
- The migrated Pool's id: reuse the disk's id; a new id.

## Decision

### Terms

These are the words of the UI, and the code uses the same ones ([sync 0001](../../sync/decisions/0001-sync-job-and-terms.md)). The `devices` folder keeps its name.

- **Disk** (`Disk`, `diskId`): a USB disk NotLost manages, the physical thing. It has a label, its USB fingerprint and port, its power state (asleep or awake), its sleep settings, its **Health** ([0005](0005-disk-health.md)) and its own problems, such as "not ready" or "may be spinning". It holds one or more Pools.
- **Partition**: a part of a Disk in its GPT partition table, shown by its number and size, such as "Partition 2, 500 GB". A Pool made on a whole Disk is shown as **Whole disk**, not by the partitions ZFS made for it.
- **Pool** (`Pool`, `poolId`): a ZFS pool on one or two Disks, shown by its ZFS name, such as `external-backup`. It has its GUID, its **layout**, its space, its retention policy, its own problems, such as "pool in use elsewhere", and its state (not imported, imported, degraded). Sync jobs, snapshots and browsing work on a Pool.
- **Layout**: **Single**, a Pool on one Partition or one Whole disk; or **Mirror**, a Pool on one Partition or Whole disk from each of two different Disks, each holding a full copy. The UI says "Mirror" for the layout and "Mirrored on <Disk A> and <Disk B>"; the sync job option is still called **Mirror** in the job form, where it means "delete files gone from the share" ([sync glossary](../../sync/glossary.md)), and the two never show on the same form.
- **The Pool's disks**: the Disks a Pool sits on, each with the Partition or Whole disk it uses. The code calls one link a **pool member** (`PoolMember`); the UI lists them as the Pool's disks.
- **Dataset**: a ZFS filesystem in a Pool, shown by its full name. The **root dataset** has the Pool's name.
- **Zvol** (`Zvol`): a ZFS volume, a block device in a Pool, shown by its full name. The UI says Zvol, not "volume" or "dataset". Where the docs say "a dataset or a zvol" they mean ZFS's own wider "dataset"; the contracts' `type: "volume"` becomes `"zvol"` when the code moves to this model.

### How they link

- A Disk has one or more Partitions, or is used whole.
- A Pool sits on exactly one Partition or Whole disk (Single), or on one from each of two different Disks (Mirror). A Disk may hold several Pools, one per Partition; a Whole disk holds only one.
- A Disk and a Pool are linked many-to-many through the pool members. Two records, rather than a pool list on the disk or disks on the pool, because each has its own life: power and Health belong to the Disk whatever Pools it holds, and jobs and snapshots to the Pool whichever Disks it sits on. A Disk with no Pool isn't managed yet: preparing one is the later "Prepare a disk" Task, which follows this model.
- Datasets and Zvols belong to one Pool. Snapshots belong to one Dataset or Zvol ([snapshots 0005](../../snapshots/decisions/0005-snapshots-per-dataset.md)).
- Partitions aren't stored on their own. They are read from the host while the Disk is awake, so a stored copy could only go stale. Each pool member stores what it needs to find its Partition again: the Disk, the Partition's GPT unique id (`PARTUUID`), whether it is a Whole disk, and the ZFS vdev GUID of that member.

### Layouts NotLost manages

- Single and two-way Mirror, with each side of a Mirror on a different Disk. These are what the Initiative asks for, and each is simple to wake, recognise and explain; a wider set can be added later without changing the model. Any other layout (raidz, a stripe over several devices, a mirror of three or more, a mirror whose two sides are on one Disk, a pool with log, cache or spare devices) is refused when a Disk is added, with `unsupported-layout` and a message naming the Pool. Such a Pool is never touched by NotLost.
- Adding or replacing a Mirror's disk is the later "Add or replace a mirror disk" Task; this decision only fixes that a Mirror has two members, each on its own Disk.

### Adding a disk

This replaces the pool part of [0001](0001-adding-and-recognising-disks.md); picking the disk, its label and fingerprint are unchanged.

- Add disk reads every Pool on the picked Disk's block devices, as [0001](0001-adding-and-recognising-disks.md) did for one. All of them are added with the Disk; the Disk is managed as a whole, so the app never exports or powers down a Disk under a Pool it doesn't know. The list is shown before the user confirms.
- A Mirror Pool whose other member is on a Disk already added is linked to it. One whose other member is on no added Disk is added with that member recorded by its vdev GUID and no Disk; it shows "Its other disk isn't added yet" and isn't woken until that Disk is added ([0007](0007-waking-leases-and-degraded-pools.md)). Adding the other Disk later links its member by vdev GUID.
- Refusals: `no-pool` (until "Prepare a disk" adds a path for blank Disks), `unsupported-layout`, `already-added`, and `pool-already-added` for a Single Pool whose GUID is already known on another Disk. `several-pools` goes.

### Recognition

This extends [0001](0001-adding-and-recognising-disks.md); a Disk is still found by its fingerprint.

- A **Disk** is found at every wake by `vendor:product:serial`, as now. A Disk without a serial is matched by vendor, product and last known port, and then checked by the GUID of any one of its Pools once that Pool is listed by `zpool import`; with several candidates the user confirms, as now.
- A **Pool** is recognised by its GUID, never its name. A pool spread over two Disks is recognised by the Pool's GUID plus each member's vdev GUID, which `zpool import` lists per device. Each member's vdev GUID must belong to that Pool and its device must be on the member's Disk (by fingerprint and `PARTUUID`). A device listed for the Pool on a Disk NotLost doesn't know, or a vdev GUID that isn't one of the stored members, makes the Pool not importable by NotLost, with the problem `unknown-member`: the Pool was changed outside NotLost.
- The helper's known-target check ([helper spec](../../platform/helper-spec.md#known-targets)) knows a Pool by a stored Pool GUID and a USB device by a stored Disk fingerprint, as before, now from two tables.

### What moves where

- **Stays on the Disk**: label, fingerprint, port, model, size, "Sleep when the queue is empty", "Spin the disk down when it sleeps", last woken, Health, and the problems about power and identity (`not-ready`, `which-disk`, `not-found`, `may-be-spinning`, `helper-unavailable`).
- **Moves to the Pool**: name, GUID, layout, space, the retention policy and the datasets' own policies, sync jobs, runs, snapshots, browsing, and the problems about the pool (`pool-in-use-elsewhere`, `export-failed`, `locked`, and the new `pool-degraded`, `pool-incomplete`, `stale-mirror-disk` and `unknown-member`). `failed` is kept on whichever of the two the failed operation acted on.
- **Audit log**: an entry about a Pool names the Pool and its Disks. The log is append-only, so old entries keep their disk id and name; the Disk keeps its id, so they still point to it.

### Storage

The schema is Drizzle, with one generated migration ([platform 0010](../../platform/decisions/0010-persistence.md)):

- `disks` keeps its id and its Disk columns and loses the pool, space and retention columns.
- `pools`: `id`, `name`, `guid` (unique), `layout` (`single` | `mirror`), the space columns, the four retention counts, the problem columns, timestamps.
- `pool_members`: `pool_id`, `disk_id` (null while its Disk isn't added), `vdev_guid` (null until the first wake after the migration), `partition_uuid` (null for a Whole disk, and until that wake), `whole_disk` (null until that wake), `missing_since` (see [0007](0007-waking-leases-and-degraded-pools.md)). Unique on `(pool_id, vdev_guid)` and on `(pool_id, disk_id)`, so a Mirror's two sides are on two Disks.
- `dataset_retention` is keyed by `(pool_id, dataset_path)`.
- `sync_jobs.disk_id` becomes `pool_id`. `sync_runs.disk_id` becomes `pool_id`, and runs gain `pool_name`, copied when queued as `disk_label` is; `disk_label` keeps the label of the Pool's Disks, joined, so History reads as before.
- `audit_entries` gains `pool_id` and `pool_name`, filled for entries about a Pool.

### Migration

Stored data moves in the same migration, run at start after the daily backup ([platform 0006](../../platform/decisions/0006-layout-backups-and-host-tools.md)), and changes nothing the user sees:

- Each `disks` row stays a Disk with the **same id**, label and settings, and its `disk_health` row stays with it.
- Each `disks` row also gets one **Pool** with a new id, its stored pool name and GUID, layout `single`, its space columns and its four retention counts. A new id keeps the two kinds of record apart; reusing the disk's id would make every later Disk with a second Pool an exception.
- Each Pool gets one pool member: its Disk, with `whole_disk`, `partition_uuid` and `vdev_guid` null. The first wake fills them from `zpool import`, before the import, so nothing is guessed in SQL.
- A disk's stored problem goes where "What moves where" puts its code: `pool-in-use-elsewhere`, `export-failed` and `locked` move to the Pool; the others, `failed` included, stay on the Disk, since the old row can't say which part failed and the next successful wake or sleep clears it either way.
- [0001](0001-adding-and-recognising-disks.md) refused a second pool on a disk but never checked a pool's layout, so a stored pool could in principle sit on devices off its disk. The first wake checks what it fills in: a pool that turns out to be a two-way Mirror is stored as one, its other side linked to an added Disk or left on no Disk (`pool-incomplete`, "Add its other disk"); any other layout gets `unsupported-layout` and isn't imported. Nothing on the pool is changed. This is the one case where the user can see a change, for a layout NotLost never managed; guessing the other device's Disk, or importing a pool whose devices NotLost doesn't know, would be worse.
- Every `dataset_retention`, `sync_jobs` and `sync_runs` row is moved from its disk to that disk's Pool. Queued and running runs are moved too, so the startup steps of [0004](0004-operation-queue-and-leases.md) find them on the Pool.
- Snapshots aren't stored: they are read from the Pool, so they need no move. A run's `snapshot_dataset` already holds the full dataset name.
- Every disk added through [0001](0001-adding-and-recognising-disks.md) has a pool name and GUID. The migration checks that before it changes anything and stops with an error if one lacks them; the backup taken just before it restores the old state.
- The user sees the same Disks, labels, settings, Health, jobs, schedules, run history, snapshots and retention after it. How a Disk with one Whole-disk Pool is shown, so that it reads as it does today, and where the old `/disks/:diskId/...` addresses lead, is for the "Design the storage management screens" Task.

## Consequences

- A Disk can hold one Pool per Partition, and a Pool can be mirrored across two Disks.
- Every place that says "the disk's pool" now says "the Pool". The sync, snapshots and browse specs follow [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md), [snapshots 0006](../../snapshots/decisions/0006-snapshots-on-a-pool.md) and [0007](0007-waking-leases-and-degraded-pools.md).
- The API's disk routes for snapshots, retention, datasets and files move to `/api/pools/:poolId/...` with the move Task, as the web app is their only client.
- A Pool changed outside NotLost (a member added or replaced from a shell) stops with `unknown-member` instead of being woken in an unknown shape.
- A layout other than Single or two-way Mirror can't be added; the user sees why.
