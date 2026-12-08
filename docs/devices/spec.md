# Devices spec

What NotLost v1 does with USB backup disks and the pools on them. Read it for the agreed scope and behaviour; open points are in the [README](README.md). The UI calls a device a **disk**.

## v1 scope

- Add a disk by picking it from the USB disks the host sees, with every pool on it ([0001](decisions/0001-adding-and-recognising-disks.md), [0006](decisions/0006-disks-pools-and-partitions.md)).
- A disk may hold several pools, one per partition, and a pool may be mirrored on two disks ([0006](decisions/0006-disks-pools-and-partitions.md)).
- Wake a pool (bind each of its disks, wait until the pool is importable, import) and sleep a disk (export each pool on it, unmount, spin down, unbind) around the pools' queues of runs ([0002](decisions/0002-wake-readiness-and-sleep.md), [0007](decisions/0007-waking-leases-and-degraded-pools.md)).
- Import a pool held by another system only by a confirmed action ([0003](decisions/0003-pool-import.md)).
- Keep a mirror pool working with one disk missing, and say so ([0007](decisions/0007-waking-leases-and-degraded-pools.md)).
- Show each disk's **Health** from its SMART data, read while it is awake and kept while it sleeps ([0005](decisions/0005-disk-health.md)).

## Behaviour

- **Model**: a disk has partitions or is used whole; a pool sits on one partition or whole disk (Single), or on one from each of two disks (Mirror). Disks and pools are linked many-to-many. Datasets and zvols live in a pool. Other layouts are refused with `unsupported-layout` ([0006](decisions/0006-disks-pools-and-partitions.md)).
- **Datasets**: create takes a name only and refuses a folder that is a mount point or isn't empty; rename stays inside the pool; destroy needs a typed confirmation and is audit-logged. Sync jobs under a renamed or destroyed dataset are warned about and keep their folder ([0008](decisions/0008-datasets-create-rename-destroy.md)). A dataset's properties can be changed in the Properties drawer ([0009](decisions/0009-dataset-properties.md)).
- **Zvols**: create thin or thick with a size in whole MiB; grow freely; shrink and destroy need a typed confirmation and are audit-logged; shrink, rename and destroy are refused while the zvol or a partition of it has holders or a mount ([0010](decisions/0010-zvols.md)).
- **Recognition**: a disk is found by `vendor:product:serial` at every wake. With no serial: vendor, product and last known port, then the GUID of one of its pools is checked; with several candidates the user confirms. A pool is found by its GUID, and each of its members by vdev GUID on its disk; a member NotLost doesn't know stops the pool with `unknown-member`.
- **Adding**: Add disk binds the disk if needed, polls until a pool has a member on its block devices (90 s, else `no-pool`), then reads every such pool, importable or imported. Each pool must be Single or a two-way Mirror with one side on this disk: two sides on one disk, a wider mirror or any other layout refuses the disk with `unsupported-layout` naming the pool. A pool GUID already stored refuses it with `pool-already-added` naming the disk or disks that hold it, unless it is a stored Mirror whose side on this disk waits on no disk: that side is linked to this disk. Otherwise the addition is `found` with the list of pools (name, GUID, layout, whole disk, partition UUID and number, and for a Mirror the disk it is mirrored with, or that its other disk isn't added yet), the disk is unbound again if the addition bound it, and nothing is saved. The user confirms the list (`POST /api/disk-additions/:additionId/confirm`; 409 `not-applicable` unless `found`), which checks `already-added` and `pool-already-added` again and saves the disk with every pool and its member in one transaction. An addition is `running`, `found`, `added` (with the disk's id) or `refused`. The nas-sync import confirms its own addition and refuses with `pool-mismatch` when its pool isn't among those found. A new Mirror is saved with its other side as a member known by its vdev GUID only, from the pool's present or absent members, and on the added disk that holds it if any; with none, the pool gets `pool-incomplete` and is never woken until that disk is added, which links the side and clears it.
- **Pool members**: each stores its disk, vdev GUID, partition UUID, partition number (null for a whole disk) and whole-disk flag. They are filled on Add disk, or from the pool listing at the first wake, and the partition number is refreshed whenever a wake finds a different one. The API gives `partitionNumber` on each member of a pool; screens show "Partition 2".
- **Waking**: a pool is woken for use and only that pool is imported. Readiness polls every 2 s, up to 90 s, then fails with "disk not ready". A Mirror's disks are found one by one: one not plugged in isn't waited for (neither found is `not-found`), and the poll waits up to 90 s for both members, then goes on with the one present. Before the import, every listed or absent vdev GUID must be a stored member's and each member's device must be on its own disk, on its stored partition; else the pool gets `unknown-member` and isn't imported.
- **Sleep**: a disk sleeps only when no pool on it is leased, exporting each of its pools first. A disk setting, on by default, sleeps it when its pools' queues are empty; a manual run can keep it awake.
- **Pool page**: the pool's layout, disks, space, leases and **Status**, as `zpool status` shows it: the state and read, write and checksum errors of the pool and each of its disks, damaged files, and the last or running scrub or resilver. The status is read through the pool's queue and only while it is imported, so it never wakes a disk: after a wake, after a scrub starts or stops, every 10 s while a scan runs and every 60 s otherwise; opening the page reads it again once it is 5 s old.
- **Scrub**: started or stopped by hand on an imported pool, with no confirmation; refused during a resilver. While it runs the pool holds an `upkeep` lease, so its disks stay awake; a manual sleep or export is refused (`scrub-running`) unless the user asks to stop the scrub. A resilver refuses them with no way round (`resilvering`).
- **Export by hand**: exports only that pool and leaves its disks bound; each then sleeps only as its own setting says. Refused while a run holds the pool, a browse is open (unless ended), a scrub or a resilver runs, or the pool isn't imported. Import is **Wake** on the pool.
- **Degraded**: a mirror pool with one disk missing imports from the other and keeps working: the missing member gets `missing_since` (kept from the first degraded wake) and the pool `pool-degraded`, shown on the pool page, on both its disks (the missing one keeps its health as last read) and as one warning per pool on the Overview. When the disk is back, the pool imports whole and ZFS resilvers it while the pool holds an `upkeep` lease; once no resilver runs and every member is online, `missing_since` and `pool-degraded` are cleared. A disk that missed changes is never imported alone (`stale-mirror-disk`). Sleeping one disk of a Mirror exports the pool, and the other disk then sleeps too when no other leased pool holds it.
- **Health**: read with `smartctl` after every wake of the disk and again hourly while it stays awake, through the disk's queue, only while one of its pools is imported; it never wakes a disk and a failed read never fails a wake. Only the latest read is kept. The Overview's disk cards and the disk page show the status (Healthy, Check soon, Replace soon, Unknown) and a dialog that explains each SMART value.
- **Overlap**: each pool has an operation queue for import and export, and each disk one for power and health; a pool operation takes its disks' queues in disk-id order. Runs, browse sessions, Wake by hand, restarts, scrubs and resilvers hold leases on a pool (browse ends 10 minutes after the last request); a pool's lease keeps each of its disks awake ([0004](decisions/0004-operation-queue-and-leases.md), [0007](decisions/0007-waking-leases-and-degraded-pools.md)).
- **Migration**: each disk stored before [0006](decisions/0006-disks-pools-and-partitions.md) became a disk with the same id and one whole-disk pool, with its jobs, runs, retention and pool problems moved to the pool; the user sees no change. The first wake fills in the pool's member and checks its layout: a pool found to be a Mirror is stored as one, its other side linked to the added disk that holds it, or left on no disk with `pool-incomplete` and not imported.

## Prepare a disk

For a blank or foreign USB disk with no pool on it ([0006](decisions/0006-disks-pools-and-partitions.md)). The page is `/disks/prepare`.

- **Which disks**: only USB disks. Internal disks are never offered. A disk that is added already, in use or a system disk is shown disabled with its reason.
- **Steps**: Pick, Wipe, Partitions, Pools, Add disk.
  - **Wipe** needs a typed confirmation and writes the audit entry "Wipe disk". A wipe removes signatures and partition tables, not the data blocks; it is not a secure erase.
  - **Partitions**: Whole disk, or 1 to 16 partitions sized in GB or TB, rounded down to whole MiB, the last one optionally **Rest of the disk**.
  - **Pools**: one Single pool per partition, with ashift 12, lz4 compression and atime off. These aren't editable. Mirrors come later, through Add a mirror disk.
  - **Add disk** adds the disk with every pool on it. It then sleeps as its setting says.
- **Back out**: destroys only the pools this preparation created, after a typed confirmation, with the audit entry "Destroy pool". The partition is blank again.
- **Resume**: `?busId=` opens the preparation at the first step not done. After a helper restart the helper has forgotten which disk is being prepared, so the page shows **Start again**, or **Go on to Add disk** once pools exist. An unplugged disk shows **Disk gone**.
- **Entry points**: the Disks header, the empty states of Disks and Overview, and **Prepare this disk** on Add disk's refusal when the disk has no pool.
- **Audit**: a wipe or a pool destroy that reached the host command writes an entry, on success and on failure. `disk-wipe` records the fingerprint, model, size, bus id, what went and the confirmation id; `pool-destroy` the name, GUID and confirmation id. A refusal before any command writes none.

## Terms

- **Disk**: a USB disk the app manages, the physical thing: label, fingerprint, power, sleep settings and Health.
- **Partition**: a part of a disk in its GPT table, shown by number and size. A pool made on a whole disk shows as **Whole disk**.
- **Pool**: a ZFS pool on one or two disks, shown by its ZFS name. Sync jobs, snapshots and browsing work on a pool.
- **Layout**: **Single** (one partition or whole disk) or **Mirror** (one from each of two disks, each a full copy).
- **The pool's disks**: the disks a pool sits on, each with its partition or whole disk; a **pool member** in code.
- **Dataset**: a ZFS filesystem in a pool; the root dataset has the pool's name.
- **Zvol**: a ZFS volume, a block device in a pool.
- **Wake / Sleep**: wake a pool: power up its disks and import it. Sleep a disk: export its pools and power it down.
- **Scrub**: ZFS reading every block of a pool to check it, and repairing what it can from a mirror's other copy.
- **Export**: a pool put out of use, its disks left powered on. Import is a pool's wake.
- **Degraded**: a mirror pool working from one disk while the other is missing.
- **Health**: the disk's overall status from its last SMART read, with the plain reasons behind it.
- **Lease**: a hold on a pool by a run, a browse session, a wake by hand, a restart, a scrub or a resilver, which keeps the pool imported and its disks awake.
