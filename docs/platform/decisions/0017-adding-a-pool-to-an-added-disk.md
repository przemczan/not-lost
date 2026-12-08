# 0017: Adding a pool to an added Disk

A Disk NotLost already manages can get another Single Pool: in free space of its GPT, on an empty Partition, or on a Partition left by a destroyed pool, whose label is cleared only after the user types the old pool's name as the helper read it from the label. The Disk's other Pools are exported first and imported again whatever happens, after a restart too. Decided for the "Add a pool to a Disk that is already added" Task on 8 December 2026, with the CTO.

This supersedes in part [0016](0016-guards-for-destructive-operations.md) ("Writing a partition table on a managed Disk … isn't in v1", the confirmation and audit tables) and [devices 0011](../../devices/decisions/0011-destroying-a-pool.md) ("Its freed Partition isn't offered for a new Pool"). It settles open question 2 of the [platform README](../README.md). It uses the ports of [0015](0015-file-system-port.md) and the terms of [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md).

## Context

Until now a Pool could only be made by Prepare a disk, on a USB disk NotLost doesn't manage yet, which is wiped first. A Disk that is added can't be wiped ([0016](0016-guards-for-destructive-operations.md)), so the space left after its Partitions, and a Partition freed by Destroy pool ([devices 0011](../../devices/decisions/0011-destroying-a-pool.md)), could never be used. The disk management acceptance on the NAS found this.

Writing to a Disk that holds the user's Pools is riskier than writing to a wiped one: a wrong start sector or a forced command loses a backup. `sgdisk` needs the kernel to re-read the table, which it refuses while a Partition of the disk is open, so the Disk's Pools can't stay imported. And `zpool destroy` leaves the labels on the Partition, which a new `zpool create` without `-f` refuses, rightly, as it can't tell them from someone else's live pool.

## Options weighed

- Where a new Pool can go: free space only; free space and an empty Partition; those and a Partition with a destroyed pool's labels; any Partition after a typed confirmation.
- The Disk's other Pools while the Disk is written: keep them imported and write anyway; export them first; refuse while any is imported.
- A table on the Disk: GPT only; GPT and MBR.
- How many Pools per Add: one; several, as Prepare does.
- Whether the user confirms a write into free space: a typed confirmation; a plain one; none.

## Decision

### Where a Pool can go

Only on a Disk with a GPT. A Disk with an MBR table, or no table, is offered no space (`wrong-table`); one holding a Whole-disk Pool is offered none either (`whole-disk-pool`), as the Pool fills it. A Disk whose free space and Partitions offer nothing gets `no-space`. Each is shown with its reason, and Add a pool is disabled.

Three kinds of space:

- **Free space**: a gap in the GPT, as the helper reads it from `lsblk` (each Partition's `START` and size, and the disk's logical sector size). A gap's start is rounded up and its end down to whole MiB, the first MiB (the primary table) and the last MiB (the backup table) are never offered, and a gap under 64 MiB, the least ZFS takes, isn't offered. The new Partition starts at the gap's start and is sized in GB or TB, rounded down to whole MiB, or takes the rest of the gap. Nothing is overwritten, so there is no typed confirmation.
- **An empty Partition**: one with no signature at all (`wipefs` finds none, `lsblk` no file system). No confirmation.
- **A Partition left by a destroyed pool**. The helper reads the label itself (`zdb -l`, with `wipefs` for the signature list) and offers it only when all of these hold:
  - the `zfs_member` label is the only kind of signature on the Partition;
  - the label's pool state is DESTROYED;
  - its pool GUID belongs to no imported pool, no importable pool and no stored Pool.

  The user types the **old pool's name as read from the label**. The helper builds the phrase; the text the UI shows is never trusted. Clearing the label is its own confirmed operation, `partition.clearDestroyedPool`, and the Pool is then made on the empty Partition.

Anything else on a Partition is shown with its reason and is never wiped or used: another file system (`file-system`), an active or exported pool's label (`pool-label`, the Disk's own Pools included), a destroyed pool's label whose GUID is known (`known-pool`), or a signature the helper doesn't know or that shares the Partition with a ZFS label (`unknown-signature`). A pool that may be someone else's live data counts as an exported pool's label.

### One Single Pool per Add

Each Add makes one Single Pool, with Prepare's fixed defaults: `ashift=12`, `compression=lz4`, `atime=off`, never `-f`. Its name is checked as in Prepare: a valid new pool name, not taken by an imported or importable pool on the host (`name-taken`), and its folder not occupied (`folder-not-empty`). Several Pools mean several Adds.

### The helper's guard: a stored Disk to add a pool to

Every write of the flow (`disk.addPartition`, `partition.clearDestroyedPool`, `pool.create` on a stored Disk) runs under the Disk's lock (`usb:<busId>`) and checks, just before its host command, in this order:

1. The disk is found through the helper's own `usb.list` lookup of the bus id (`NotFound` otherwise). A disk that isn't behind USB can't be named.
2. No partition of it belongs to a system pool, imported or not (`target-system`).
3. It is a **stored Disk**: its fingerprint is in a `disks` row (`not-stored` otherwise). A disk being prepared keeps its own path.
4. Nothing on it is in use (`target-in-use`): mounted, in swap, with holders, or a device of **any** imported pool. The Disk's own Pools must be exported by then: this is the check right before `sgdisk` runs.
5. It has a GPT (`wrong-table`) and no Whole-disk Pool (`whole-disk-pool`).

Then each operation checks its own space:

- `disk.addPartition`: the start is a free space's start as the helper reads it now (`space-not-free`), and the size is a whole MiB of at least 64 MiB (`space-too-small`) that fits the gap (`space-not-free`). It runs `sgdisk --new=<n>:<first sector>:<last sector> --typecode=<n>:<type>`, never `--clear` and never `--force`, with `<n>` the lowest free number, then `udevadm settle`. It then reads the table again and checks that every Partition that was there is unchanged (number, unique id, start and size) and that the new one is there at the asked start and size; otherwise it fails with the host's view.
- `partition.clearDestroyedPool`: the three conditions above hold now (`partition-not-free` otherwise), then the confirmation. It runs `zpool labelclear` on the Partition's stable path, never `-f`: ZFS doesn't count a destroyed pool's label as in use, so it clears it, and refuses an active or exported pool's label itself. It then reads the layout again and fails when any signature is left on the Partition.
- `pool.create` on a stored Disk: the Partition has no signature at all (`partition-not-free`). It never takes the Whole disk.

`sgdisk` and `zpool` never get a force flag in this flow (Prepare's wipe keeps its own `zpool labelclear -f`, after its typed confirmation), so the kernel's exclusive open still refuses a device in use.

`disk.readPoolSpaces` reads a stored Disk's layout and what each space holds for this flow, under the same first three checks; it reads only, so it doesn't refuse a Disk whose Pools are imported.

### The Disk's other Pools

- The server refuses an Add, as Export is refused, while a Pool on the Disk is held by a run (`run-active`), a browse session (`browsing`), a scrub (`scrub-running`) or a resilver (`resilvering`), or is open read-only (`read-only`), and while another flow holds the Disk (`busy`).
- The flow wakes the Disk's **power** only (bind and readiness). It doesn't import the Disk's Pools.
- It exports every imported Pool on the Disk, named by its stored GUID, and records their GUIDs before the first export.
- It holds the Disk's queue for the whole flow, so no wake, sleep or run starts on it meanwhile. The helper holds the Disk's lock for each of its steps.
- [0016](0016-guards-for-destructive-operations.md)'s guards stay as they are: nothing on the Disk is in use while it is written to.

### Re-import whatever happens

- The server stores each Add as a **pool addition**: the Disk, the step it reached (`exporting`, `exported`, `partition-written`, `label-cleared`, `pool-created`, `reimporting`, `done`, `failed`), the GUIDs of the Pools it exported, the new Pool's name and the error. Each step is stored before the next one starts.
- On success and on a failure at any step, the Pools it exported are imported again by GUID.
- At server start, when the helper connects again, and on each later pass that reaches the helper (a re-import the helper didn't answer in time), an addition that is neither `done` nor `failed` and isn't running imports its exported Pools again. It ends `done` when its Pool is stored, `failed` otherwise.
- An export that fails is saved on its Pool as Export saves it (`export-failed`), so a Pool left imported says why.
- Reading the Disk's spaces, and an Add refused after that read, let a Disk the read powered on sleep again as its setting says.
- A re-import that fails never hides a Pool: the Pool shows as not imported with the `failed` problem and the host's message, and the Disk says so.
- The confirmation, held in the helper's memory, doesn't survive a helper restart: a destroyed pool's label not yet cleared then needs a new confirmation.

### Afterwards

- The new Pool and its member (vdev GUID, partition unique id and number) are stored at once, in one transaction, linked to the Disk. There is no Add disk step.
- The new Pool is imported when it is made. The Disk then sleeps as its setting says, as after Add disk in Prepare.

### Confirmations, audit and journal

0016's confirmation table gains a row:

| Operation                      | The user types                              | Preview the helper answers                                                                                  |
| ------------------------------ | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `partition.clearDestroyedPool` | the old pool's name, as read from its label | the disk (bus id, fingerprint, name), the Partition (number, unique id, size), the old pool's name and GUID |

- `confirmation.issue` for it runs the read checks (USB, no system pool, a stored Disk) and the three label conditions, not the in-use check: the Disk's Pools are still imported when the user confirms, and are exported only once the Add starts. The in-use check runs when the confirmation is used.
- The confirmation's identity is the disk's fingerprint, the Partition's unique id and the old pool's GUID. A Partition rewritten or a label changed between the dialog and the Add makes it stale.

0016's audit table gains two actions, each written through `audit.record(...)` once the helper ran the host command, on success and on failure:

| Action            | Written for                                       |
| ----------------- | ------------------------------------------------- |
| `partition-clear` | `partition.clearDestroyedPool`                    |
| `pool-add`        | `pool.create` on a stored Disk, and the Add's end |

- `partition-clear` names the Disk, and in `detail` the Partition (number and unique id), the old pool's name and GUID, and the confirmation id.
- `pool-add` names the Disk and the new Pool, and in `detail` the space it took (free space with start and size, or the Partition's number), the Pools exported and whether each was imported again, and on failure the host's message. So a write to a managed Disk always leaves a record. A partition written into free space is in this entry; it has none of its own.
- A request refused before any host command writes no audit entry.
- The helper's journal line for `partition.clearDestroyedPool` names the cleared pool GUID as its target identity, with the confirmation id and the outcome. The typed text is logged nowhere.

## Consequences

- The space left on an added Disk, and a Partition freed by Destroy pool, can take a new Pool without removing the Disk.
- An Add takes the Disk's Pools out of use for its length, about as long as a sleep and a wake. Runs wait on the Disk's queue.
- A Partition holding another system's data, or a pool that may still be live, is never touched by the flow. The user wipes such a disk through Remove disk and Prepare.
- The helper gains `disk.readPoolSpaces`, `disk.addPartition` and `partition.clearDestroyedPool`, and `pool.create` takes a stored Disk's empty Partition. Each refusal rule gets its own test ([0003](0003-runtime-and-root-access.md)).
- The server gains the `pool_additions` table and resumes an unfinished Add at start and when the helper reconnects.
- The flow wants a check on the NAS once it is released, as the rest of disk management had.

## Out of scope

- An MBR Disk, a new table on an added Disk, and resizing or moving a Partition.
- A Mirror made by Add a pool: a new Pool is Single; Add a mirror disk makes it a Mirror.
- Clearing anything other than a destroyed pool's label on an added Disk.
