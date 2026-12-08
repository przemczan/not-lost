# 0015: File-system port

Storage work goes through a file-system-neutral `FileSystemPort` in `packages/host`, covering pools, datasets, zvols, their properties, pool status and scrub. ZFS is its only implementation. Wiping a disk and writing its partition table go through a separate `DiskPreparationPort`. Snapshots, holds, user properties and anything else only ZFS has stay on `ZfsPort`. The existing `ZfsPort` moves onto the new port in three steps, not in one rewrite. Decided for the Manage disk Initiative on 8 December 2026.

This supersedes in part [0014](0014-host-adapters-and-testing.md) (its list of ports, and the ZFS port holding pools and datasets). The guards on the destructive operations below are in [0016](0016-guards-for-destructive-operations.md). The terms Disk, Partition, Pool, Dataset and Zvol are those of [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md).

## Context

Today one `ZfsPort` ([0014](0014-host-adapters-and-testing.md)) holds everything ZFS: pool listing, import and export (the `zpool` commands), dataset listing, mount and unmount, and snapshots and holds (the `zfs` commands). `RealZfsPort` runs both CLIs and parses their output in `real/parse/zfs.ts` and `real/parse/zpool.ts`. `FakeZfsPort` keeps pools, datasets and snapshots in one in-memory state, and `contract/zfs.contract.ts` runs against both.

Only the helper calls the port (`apps/helper`). `TargetGuard` (`targets.ts`) lists imported pools and datasets. `operations/zfs.ts` serves the `zpool.*` and `zfs.*` operations. `operations/rsync.ts` and `files/viewResolution.ts` list datasets and snapshots. The server reaches all of them through the helper socket ([0013](0013-helper-protocol.md)) and its tests use `FakeZfsPort` behind a test helper.

The Manage disk Initiative adds creating and destroying pools, scrub, pool status, mirror disks, creating, renaming and destroying datasets, their properties, and zvols. It also asks for a file-system-neutral port, so that another file system can be added later without reworking the app. Preparing a disk adds wiping it and writing a partition table, which aren't about any file system.

## Options weighed

- Where the new operations go: grow `ZfsPort`; a neutral `FileSystemPort` for what any pooled file system has, with `ZfsPort` kept for what only ZFS has; a neutral port per area (`PoolPort`, `DatasetPort`, `ZvolPort`).
- Disk preparation: methods on the file-system port; methods on `UsbPort`; a port of its own.
- Properties: a neutral property set with typed values; ZFS property names and strings passed through.
- Moving the callers: all at once; in steps, with the old methods removed as each caller moves; an adapter that wraps `ZfsPort` behind the new interface, kept for good.
- The name of a ZFS volume in the port: `Volume`; `Zvol`, the UI's word.

## Decision

### Two new ports, one ZFS port

| Port                  | What it covers                                                                                                    | Implementation                                                                     |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `FileSystemPort`      | Pools, Datasets, Zvols, their properties, pool status and scrub, mirror disks, mounting, clearing its own labels. | `ZfsFileSystem` in `real/`, `FakeFileSystem` in `fakes/`                           |
| `DiskPreparationPort` | Reading a Disk's partitions and signatures, wiping a Disk, writing its partition table.                           | `RealDiskPreparationPort` in `real/` (util-linux and `sgdisk`), a fake in `fakes/` |
| `ZfsPort`             | What only ZFS has: snapshots, holds, the `notlost:label` user property, ZFS-only properties, `zfs version`.       | `RealZfsPort`, `FakeZfsPort`, as now, without the pool and dataset methods         |

- One neutral `FileSystemPort` rather than one per area: a pool, its datasets and its zvols share one name space and one lock in the helper (`pool:<guid>`), and one adapter answers for all of them. A split by area would give three interfaces with one implementation each and no boundary to show for it.
- `DiskPreparationPort` is its own port: wiping and partitioning are about a block device, whatever file system goes on it later, and they run other tools (`wipefs`, `sgdisk`) than the file system does. `UsbPort` stays about USB power and identity.
- ZFS is the only implementation. A pool's file system isn't stored: every Pool is ZFS. When a second file system comes, `pools` gains a file-system column with `zfs` as its default, and the helper wires one `FileSystemPort` per file system.

### `FileSystemPort`

The shape the port Task builds. Names follow [devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md): a Dataset is a file system in a Pool, a Zvol a block device in a Pool, and neither word is ZFS's wider "dataset".

```ts
interface FileSystemPort {
  // Pools
  listImportablePools(): Promise<ImportablePool[]>;
  listImportedPools(): Promise<ImportedPool[]>;
  /** `force` and `readOnly` can't be combined; a read-only import is never forced. */
  importPool(guid: string, options?: { readonly force: true } | { readonly readOnly: true }): Promise<void>;
  exportPool(pool: string): Promise<void>;
  createPool(pool: NewPool): Promise<ImportedPool>;
  destroyPool(pool: string): Promise<void>;
  poolStatus(pool: string): Promise<PoolStatus>;
  startScrub(pool: string): Promise<void>;
  stopScrub(pool: string): Promise<void>;
  /** Makes a Single pool a Mirror; answers the new leaf's vdev GUID. */
  attachMirrorDevice(pool: string, existingMember: MemberRef, newDevice: DeviceRef): Promise<{ vdevGuid: string }>;
  /** Gives a Mirror's side, present or missing, a new device; answers the new leaf's vdev GUID. */
  replaceMirrorDevice(pool: string, oldMember: MemberRef, newDevice: DeviceRef): Promise<{ vdevGuid: string }>;

  // Datasets and Zvols
  listDatasets(pool: string): Promise<(Dataset | Zvol)[]>;
  mountDataset(name: string): Promise<void>;
  unmountDataset(name: string): Promise<void>;
  createDataset(name: string, properties?: DatasetPropertyChanges): Promise<void>;
  renameDataset(name: string, newName: string): Promise<void>;
  createZvol(name: string, sizeBytes: number, options?: { readonly sparse?: boolean }): Promise<void>;
  resizeZvol(name: string, sizeBytes: number): Promise<void>;
  /** A Dataset or a Zvol and everything below it. A dry run answers what would go and changes nothing. */
  destroy(name: string, options: { readonly dryRun: boolean }): Promise<DestroyOutcome>;

  // Properties
  getProperties(name: string): Promise<DatasetProperties>;
  setProperties(name: string, changes: DatasetPropertyChanges): Promise<void>;
  compressionAlgorithms(): readonly string[];

  // Before a Disk is wiped: the file system's own labels on a device, which a generic wipe can miss.
  clearLabels(device: DeviceRef): Promise<void>;
  /** The GPT partition type a Partition made for this file system gets. */
  readonly partitionType: string;
}
```

- **Pools.** `NewPool` is `{ name, layout: "single" | "mirror", devices: DeviceRef[] (1 or 2), properties?: DatasetPropertyChanges }`; the properties are the root dataset's. The ZFS adapter creates a pool with `ashift=12`, `compression=lz4` and `atime=off` unless the properties say otherwise: 4 KiB sectors suit every current USB disk, and the two others are the usual defaults for a backup pool. `ImportablePool` and `ImportedPool` keep today's fields; `ImportedPool` gains `layout` and `readOnly`, read from `zpool list`'s `readonly` property: true for a pool opened with `importPool(guid, { readOnly: true })`, which runs `zpool import -o readonly=on` ([devices 0012](../../devices/decisions/0012-opening-a-stale-mirror-disk-read-only.md)). A ZFS failure saying "pool is read-only" has the reason `read-only`. `importPool`, `exportPool` and both listings move here from `ZfsPort` unchanged.
- **`PoolStatus`**: `state` (`online`, `degraded`, `faulted`, `offline`, `unavailable`, `removed`, `suspended`); `members[]` with each one's `device` (kernel name, or `null` when missing), `vdevGuid`, `state` and its `readErrors`, `writeErrors` and `checksumErrors`; `scan`, the last or running scrub or resilver (`kind`, `state`, `progress` from 0 to 1, `startedAt`, `finishedAt`, `bytesRepaired`, `errors`), or `null`; `dataErrors`, the count of damaged files; `message`, the host's own explanation, or `null`. The states are ZFS's words. Another file system maps onto them; they are the states the UI needs to tell apart.
- **`DeviceRef`** is a stable device path the helper built: `/dev/disk/by-partuuid/<uuid>` for a Partition, `/dev/disk/by-id/<id>` for a Whole disk. The port refuses any other path (`InvalidBlockDevice`) before it runs anything, as `UsbPort.spinDown` does for a kernel name. Stable paths, so a pool doesn't record `sdb`, which changes when a disk is plugged in again. `MemberRef` is a member's vdev GUID, decimal text, so a missing member can be named: it has no device, and a kernel name changes anyway. The port refuses anything else (`InvalidBlockDevice`) before it runs anything.
- **`destroy`** works on a Dataset or a Zvol, never on a pool's root dataset (that is `destroyPool`). It takes everything below the target with it: Datasets, Zvols and snapshots. `DestroyOutcome` is `{ candidates: { name, type: "filesystem" | "zvol" | "snapshot" }[], reclaimBytes, ok, message }`. A dry run fills `candidates`, the preview [0016](0016-guards-for-destructive-operations.md) confirms.
- **`resizeZvol`** grows or shrinks; shrinking loses the data past the new end, so [0016](0016-guards-for-destructive-operations.md) confirms it. A Zvol is `{ name, type: "zvol", sizeBytes, sparse }`. The `type: "volume"` of today's `Dataset` becomes `"zvol"`, as [snapshots 0006](../../snapshots/decisions/0006-snapshots-on-a-pool.md) says.
- **Mounting** moves here from `ZfsPort` unchanged.
- **Layout and members, from the labels.** Added in step 2, for the storage model ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)). Both listings also answer `layout` (`single`, `mirror` or `other`) and `members[]`, each leaf device's `vdevGuid`, `disk`, `partitionUuid` (null for a Whole disk), `partitionNumber` and `wholeDisk`. `zpool import` doesn't print vdev GUIDs, so the ZFS adapter reads each leaf's label with `zdb -l <device>`, which only reads, and keeps the labels of that pool's GUID. `zpool import` names a Whole disk's leaf by its disk, so a disk without that label has its partitions read. A label shows only its own top-level vdev, so `layout` comes from the label's `vdev_tree` and `vdev_children`, plus whether the config tree of `zpool import` or `zpool status` has log, cache, spare, special or dedup devices, which a data device's label doesn't name. The `PARTUUID` comes from `/dev/disk/by-partuuid`. _Added with Add disk for several pools:_ `partitionNumber` is the Partition's number on its disk (2 for `sdb2`), read from `/sys/class/block/<name>/partition`, and null for a Whole disk, so a screen can say "Partition 2" without reading the Disk's layout. The listings carry them rather than a method of their own, so a pool and its layout are always read together and the helper serves them as they come. An imported pool's labels are read again only when its leaves in `zpool status` change, since the imported pools are listed every few seconds and before every dataset and file operation; a label read that times out counts as no label, so one hung disk doesn't fail the listing. The parser is pure and checked with recorded `zdb -l` output. _Added by the Mirror pools Task ([devices 0007](../../devices/decisions/0007-waking-leases-and-degraded-pools.md)):_ both listings also answer `absentMembers`, the vdev GUIDs of the children of the label's top-level mirror that no leaf of the pool was read of, since a present side's label names every child, the missing one too. Before it, `members` listed only leaves on a disk, so a missing side's vdev GUID was never listed. It is `[]` for a Single pool, a mirror with both sides present and a top-level vdev that is not a mirror; for `other`, it is whatever the first data label's top-level mirror gives. A child that is not a leaf (`replacing`, `spare`) is present when a leaf below it is.
- **Status and scrub, from two `zpool status` trees.** Added with pool status and scrub. `poolStatus` reads `zpool status -P -L -p <pool>`, which names each leaf by its path and gives its state and exact error counts, and `zpool status -g -p <pool>`, which prints the same tree with vdev GUIDs for names. The ZFS adapter zips the two trees by position, so each leaf gets its vdev GUID without reading a label. A path is resolved to its disk as the listings resolve theirs, and a file-backed leaf keeps its path. A missing leaf (shown by its GUID or with `was <path>`, or unavailable or removed) answers `device: null`. `zpool status` prints a scan's dates in the host's local time, and a finished scan only its end and duration, so the start is the end less the duration; a canceled one keeps only its end. `startScrub` runs `zpool scrub <pool>` and `stopScrub` runs `zpool scrub -s <pool>`. Starting while a scrub runs and stopping when none runs both succeed, so a caller never has to read the status first. While the pool resilvers, ZFS refuses both, so a resilver is never canceled, and the adapter throws ZFS's message (`busy`). The parser is pure and checked with hand-written `zpool status -p` output of OpenZFS 2.2.
- **Attach and replace.** Added with Add or replace a mirror disk. `attachMirrorDevice` runs `zpool attach <pool> <guid> <ref>` and `replaceMirrorDevice` runs `zpool replace <pool> <guid> <ref>`, never `-f`, so a device with a label, in use or too small makes ZFS refuse it. The existing member is named by its vdev GUID, because a missing side has no device to name. Both return once the resilver has started; the adapter then reads `poolStatus` and answers the vdev GUID of the present leaf whose kernel name is the one the ref resolves to, or a partition of it, as ZFS partitions a Whole disk it is given. While ZFS resilvers onto a new device, the side being replaced is a `replacing-N` vdev holding the old leaf first and the new one after; it detaches the old leaf when the resilver ends. `PoolStatusMember.replacing` is `"old"` or `"new"` for those two leaves, read from the `-P -L` tree (`-g` names that vdev by its GUID too), and `null` for every other leaf. In the labels, a mirror whose child is a `replacing` vdev of leaves is still `mirror`, with every leaf present as a member, so three members while a present side is replaced, each on a different disk. A missing old leaf is not in `absentMembers`, as its `replacing` vdev has a leaf present. A `replacing` vdev directly under the pool, a Single pool's leaf being replaced, reads as `other`. The fake starts a resilver on either call; a test ends it with `FakeZfsHost.finishResilver(pool)` or `advanceScan(pool, { finish: true })`, which detaches the old leaves.

### Properties

A neutral, typed property set rather than ZFS's names and strings, so callers and the UI don't parse ZFS values and a second file system can map the same set.

| Property           | Type                    | ZFS                          | Notes                                                 |
| ------------------ | ----------------------- | ---------------------------- | ----------------------------------------------------- |
| `compression`      | `"off"` or an algorithm | `compression`                | Algorithms from `compressionAlgorithms()`.            |
| `quotaBytes`       | number or `null` (none) | `quota`                      | Datasets only.                                        |
| `reservationBytes` | number or `null` (none) | `reservation`                | Datasets only.                                        |
| `mountpoint`       | absolute path or `null` | `mountpoint` (`none` = null) | Datasets only. `legacy` is read as `null`, never set. |
| `readOnly`         | boolean                 | `readonly`                   |                                                       |
| `accessTime`       | boolean                 | `atime`                      | Datasets only.                                        |

- `getProperties` answers each one as `{ value, source: "local" | "inherited" | "default" }`, so the UI can show where a value comes from.
- `DatasetPropertyChanges` sets a value, or `"inherit"` to drop the local value (`zfs inherit`). A property that doesn't apply (a quota on a Zvol) is refused before anything runs.
- **Added with "Change dataset properties".** `PropertyReading` carries `inheritedFrom` and `valueIfInherited`. `compressionAlgorithms()` answers `lz4`, `zstd`, `gzip`, `zle` and `lzjb`. The `listDatasets` rows gain `compression`, `quotaBytes` and `readOnly`. ZFS can't inherit quota or reservation, so inherit sets `none`. `getProperties` is one `zfs get` of the dataset and its parent.
- **Found on the NAS host** ([acceptance](../research/acceptance-nas-disk-management.md)): OpenZFS's default `compression` is `on` from 2.2 and `off` before. A pool's root dataset has no parent to read it from, so its `valueIfInherited` comes from `zfs version`.
- The Initiative's "and the like" grows this table, one row per property, when a Task needs it. A property with no meaning outside ZFS (`recordsize`, `volblocksize`, `copies`, `dedup`, `sync`, `snapdir`, `xattr`, `acltype`, encryption) goes on `ZfsPort` instead.

### What stays ZFS-specific

- **Snapshots and holds**: `listSnapshots`, `createSnapshot`, `destroySnapshots`, `hold`, `release` and `listHolds` stay on `ZfsPort`, as do their helper operations `zfs.snapshot`, `zfs.destroySnapshots` and the rest. Snapshots are a ZFS feature in NotLost ([snapshots 0001](../../snapshots/decisions/0001-engine-creation-and-naming.md)); a neutral snapshot would only be guessed at from one file system.
- **Send and receive**: NotLost doesn't use them. If a later Task does, they go on `ZfsPort`.
- **User properties** (`notlost:label`), **ZFS-only properties**, **encryption and keys** ([browse 0005](../../browse/decisions/0005-encrypted-disks-and-snapshot-view.md)), **`zfs version`** and the OpenZFS 2.1 check stay on `ZfsPort`.
- **Label clearing** is ZFS's own (`zpool labelclear`), reached through `FileSystemPort.clearLabels`, so the wipe flow doesn't name ZFS.
- **How callers reach them**: the helper wires both ports (`ports.fileSystem`, `ports.zfs`) and an operation uses the one it needs. Server features that are ZFS-only by nature (Snapshots, Browse's snapshot view) keep calling `zfs.*` operations. With a second file system, those features would be offered only on ZFS Pools, read from the Pool's file-system column.

### `DiskPreparationPort`

```ts
interface DiskPreparationPort {
  /** Partitions and signatures of a whole disk, by kernel name (`sdb`). */
  readLayout(disk: string): Promise<DiskLayout>;
  /** Removes every signature from each partition and the disk, then both GPT copies and the protective MBR. */
  wipe(disk: string): Promise<void>;
  /** Writes a new GPT on a disk with none. Answers each Partition's number and unique id. */
  writePartitionTable(disk: string, partitions: readonly NewPartition[]): Promise<Partition[]>;
  /** The disk's `/dev/disk/by-id/usb-…` link, as a `DeviceRef` for a pool on the Whole disk. */
  wholeDiskRef(disk: string): Promise<DeviceRef>;
}
```

- `disk` is a kernel name matching `^sd[a-z]+$` (`KERNEL_DISK_NAME`), refused otherwise, as for `spinDown`. The helper finds it from a USB bus id itself ([0016](0016-guards-for-destructive-operations.md)).
- `DiskLayout` is `{ sizeBytes, tableType: "gpt" | "dos" | null, partitions: Partition[], signatures: { device, type }[] }`. A `Partition` is `{ number, uuid, typeGuid, sizeBytes, fileSystem }`. `signatures` is everything `wipefs` finds on the disk and its partitions.
- `NewPartition` is `{ sizeBytes | "rest", typeGuid }`, aligned to 1 MiB. The type comes from `FileSystemPort.partitionType`. ZFS's is `6A898CC3-1DD2-11B2-99A6-080020736631`, the type `zpool create` gives its own partitions.
- A Pool on a Whole disk needs no partition table from NotLost: `zpool create` writes its own.
- **Found on the NAS host** ([acceptance](../research/acceptance-nas-disk-management.md#zdb--l-behaviour)): a Whole disk pool's label is on the disk's first partition, and `zdb -l` of the whole device fails (exit 2). On a disk with several partitions, `zdb -l` of the whole device prints the last partition's label 2 with "Bad label cksum" and exits 1. A label is read from the disk, then its partitions, and taken only on exit 0 with the pool's GUID. The partitions NotLost writes start on 1 MiB boundaries.
- **Added with Prepare a disk:** `wholeDiskRef(disk)` answers the disk's `/dev/disk/by-id/usb-…` link whose realpath is the disk, which `pool.create` passes to `zpool create` for a Whole disk. It reads the links udev made and runs no command. It throws `DiskPreparationFailed` with reason `not-found` when no such link exists. `FileSystemPort.createPool` and `destroyPool` were already in the port above and are now built: `createPool` runs `zpool create -o ashift=12 -O compression=lz4 -O atime=off <name> <device>`, never `-f`, and `destroyPool` runs `zpool destroy <pool>`, never `-f`.
- A wipe removes signatures and the partition table, not the data blocks. The data can't be used any more, but recovery tools could still read it. It isn't a secure erase, and the UI must not call it one.

### Moving the callers

In three steps, each a Task that leaves `pnpm test` green and the wire working.

1. **Host package and helper internals**, in "Add the file-system port and the disk-preparation port to the host package and helper". Add `FileSystemPort`, `DiskPreparationPort`, their real adapters, fakes and contract suites. `ZfsFileSystem` and `RealZfsPort` are two classes on the same runner and the same `real/parse/*` parsers. One `FakeZfsHost` holds the in-memory state, pools, datasets and snapshots together, and hands out its two views, `.fileSystem` and `.zfs`, so the fakes can't disagree. Move `listImportablePools`, `listImportedPools`, `importPool`, `exportPool`, `listDatasets`, `mountDataset` and `unmountDataset` to `FileSystemPort`, and remove them from `ZfsPort` in the same Task. Switch every helper caller: `TargetGuard`, `operations/zfs.ts` (pool and mount operations), `operations/rsync.ts` and `files/viewResolution.ts`. `HostPorts` and `createRealHost` gain `fileSystem` and `diskPreparation`. No wire name changes yet, so the server is untouched apart from its test helpers' fakes.
2. **Wire names and contract types**, in "Move disks, pools, runs and snapshots onto the new storage model", which already touches every server caller. Rename the helper operations, keeping their arguments and rules: `zpool.listImportable` → `pool.listImportable`, `zpool.listImported` → `pool.listImported`, `zpool.import` and `zpool.importForce` → `pool.import` and `pool.importForce`, `zpool.export` → `pool.export`, `zfs.listDatasets` → `dataset.list`, `zfs.mount` and `zfs.unmount` → `dataset.mount` and `dataset.unmount`. The contracts' `type: "volume"` becomes `"zvol"`. Server and helper ship in one release, so there is no period with both names. `helper.status` reports protocol 2.
3. **New operations**, each in the feature Task that uses it: Prepare a disk, the datasets, properties and zvols Tasks, pool status and scrub, and mirror disks. Each adds its port methods, the adapter, the fake, contract tests and its helper operation, as [0014](0014-host-adapters-and-testing.md) says. The operations, their rules and their host commands are listed in the [helper spec](../helper-spec.md#storage-operations).

No adapter wraps the old `ZfsPort` behind the new interface: each method moves once and the old one goes in the same Task, so there is never a second way in.

### Naming

- The port and its types use the UI's words ([devices 0006](../../devices/decisions/0006-disks-pools-and-partitions.md)): `Pool`, `Dataset`, `Zvol`, `Partition`, `Disk`. The storage model chose **Zvol**, not "volume", in the UI and the code, so the port says `Zvol` too. A second file system's block volume would map onto it; the word only shows on ZFS Pools while ZFS is the only one.
- Helper operations take the neutral prefixes `pool.`, `dataset.`, `zvol.` and `disk.`. `zfs.` stays for what is ZFS-only.

## Consequences

- Storage code in the helper and the server talks about Pools, Datasets and Zvols, not `zpool` and `zfs`. A second file system needs one adapter, a column on `pools` and its own label-clearing and partition type, and no rework of the callers.
- `ZfsPort` shrinks to snapshots, holds and ZFS-only properties, and gets a sibling port on the same parsers.
- The contract suite for `FileSystemPort` runs against `FakeFileSystem` and, in the real ZFS tests, against `ZfsFileSystem` on file-backed pools. `DiskPreparationPort` can't run on file-backed pools: its real adapter is checked with recorded `lsblk`, `wipefs` and `sgdisk` output as fixtures, in the opt-in real tests on loop devices (`losetup`, root only, never in `pnpm test`; only the tests build the adapter to accept `loop<n>` names), and on a USB disk in the acceptance checklist.
- `pnpm test` still runs without root, ZFS or a USB disk.
- Step 2 renames wire operations, so the helper-spec allow-list and the server's typed client change in that Task, and the protocol goes to 2.
