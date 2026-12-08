import {
  assertDestroyTarget,
  assertDeviceRef,
  assertExistingPoolName,
  assertMemberRef,
  assertPoolName,
  assertPropertiesApply,
  assertPropertyValues,
  assertZvolSize,
  propertyAppliesTo,
  propertyChangeEntries,
  type Dataset,
  type DatasetProperties,
  type DatasetPropertyChanges,
  type DestroyOutcome,
  type DeviceLabel,
  type DeviceRef,
  type FileSystemPort,
  type ImportablePool,
  type ImportedPool,
  type ImportPoolOptions,
  type MemberRef,
  type NewPool,
  type PoolLayout,
  type PoolMember,
  type PoolStatus,
  type PoolStatusMember,
} from "../ports/fileSystem.ts";
import { CommandTimedOut, InvalidDatasetTarget, ZfsOperationFailed } from "../errors.ts";
import { ZFS_COMPRESSION_ALGORITHMS, ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import path from "node:path";
import {
  isPartition,
  parentDisk,
  partitionNumberOf,
  partitionUuidOf,
  partitionsOf,
  resolveBlockDevice,
  resolveParentDisks,
  type BlockDeviceLocations,
} from "./blockDevices.ts";
import { absentMirrorChildren, layoutFromLabel, parseZdbLabel, type ZfsLabel } from "./parse/zdbLabel.ts";
import {
  DATASET_COLUMNS,
  DATASET_TYPES,
  datasetTypeArgv,
  defaultCompression,
  destroyCandidateTypesArgv,
  getPropertiesArgv,
  parseDatasetDestroyPlan,
  parseDatasets,
  parseDatasetTypeValue,
  parseProperties,
  parseZfsVersion,
  zfsPropertyChanges,
} from "./parse/zfs.ts";
import { parsePoolStatus, type ParsedStatusLeaf } from "./parse/zpoolStatus.ts";
import { ZPOOL_LIST_COLUMNS, parseImportablePools, parseImportedPools, parsePoolStatusVdevs, type ParsedPoolTree } from "./parse/zpool.ts";
import type { CommandRunner } from "./runner.ts";
import { ZDB_LABEL_TIMEOUT_MS, ZFS_POOL_TIMEOUT_MS, ZFS_QUICK_TIMEOUT_MS } from "./timeouts.ts";
import { executeZfs, type ZfsHostOptions } from "./zfsCommand.ts";

/** How many times `readStatus` reads both status trees before it gives up on a pool whose devices keep changing. */
const STATUS_READ_ATTEMPTS = 3;

/** A pool's disks, layout, members and absent members, as both listings answer them. */
type PoolTree = Pick<ImportedPool, "devices" | "layout" | "members" | "absentMembers">;

/** `FileSystemPort` on OpenZFS: the `zpool` commands, and `zfs` for datasets and mounting. */
export class ZfsFileSystem implements FileSystemPort {
  readonly partitionType = ZFS_PARTITION_TYPE;
  private readonly runner: CommandRunner;
  private readonly deviceDirectories: readonly string[];
  private readonly blockDevices: BlockDeviceLocations;
  /** The trees of the imported pools by GUID, with the leaves they were read from (`importedTree`). */
  private readonly importedTrees = new Map<string, { leaves: string; tree: PoolTree }>();
  /** The host's default `compression`, read once from `zfs version` (`defaultCompression`). */
  private hostDefaultCompression: string | null = null;

  constructor({ runner, deviceDirectories = [], blockDevices = {} }: ZfsHostOptions) {
    this.runner = runner;
    this.deviceDirectories = deviceDirectories;
    this.blockDevices = blockDevices;
  }

  private execute(argv: readonly string[], timeoutMs = ZFS_QUICK_TIMEOUT_MS): Promise<string> {
    return executeZfs(this.runner, argv, timeoutMs);
  }

  private searchArgs(): string[] {
    return this.deviceDirectories.flatMap((directory) => ["-d", directory]);
  }

  async listImportablePools(): Promise<ImportablePool[]> {
    const parsed = parseImportablePools(await this.execute(["zpool", "import", ...this.searchArgs()], ZFS_POOL_TIMEOUT_MS));
    const pools: ImportablePool[] = [];
    for (const { vdevs, hasAuxiliaryVdevs, ...pool } of parsed) {
      pools.push({ ...pool, ...(await this.readTree(pool.guid, { vdevs, hasAuxiliaryVdevs })).tree });
    }
    return pools;
  }

  async listImportedPools(): Promise<ImportedPool[]> {
    const listed = parseImportedPools(await this.execute(["zpool", "list", "-Hp", "-o", ZPOOL_LIST_COLUMNS]));
    if (listed.length === 0) return [];
    // One status of every pool: the helper's target checks list the imported pools often, and a pool exported since
    // the list just has no block, so it gets no devices instead of failing the whole listing.
    const vdevsByPool = parsePoolStatusVdevs(await this.execute(["zpool", "status", "-P", "-L"]));
    const pools: ImportedPool[] = [];
    for (const pool of listed) {
      pools.push({
        ...pool,
        ...(await this.importedTree(pool.guid, vdevsByPool.get(pool.name) ?? { vdevs: [], hasAuxiliaryVdevs: false })),
      });
    }
    for (const guid of this.importedTrees.keys()) {
      if (!listed.some((pool) => pool.guid === guid)) this.importedTrees.delete(guid);
    }
    return pools;
  }

  /**
   * An imported pool's tree, read again only when its leaves change: the imported pools are listed every few seconds and
   * before every dataset and file operation, and an imported pool's labels change only with its leaves (attach, detach,
   * replace). A pool exported since is dropped from the cache, so an import reads it afresh.
   */
  private async importedTree(guid: string, parsed: ParsedPoolTree): Promise<PoolTree> {
    const leaves = JSON.stringify(parsed);
    const cached = this.importedTrees.get(guid);
    if (cached?.leaves === leaves) return cached.tree;
    const { tree, complete } = await this.readTree(guid, parsed);
    if (complete) this.importedTrees.set(guid, { leaves, tree });
    else this.importedTrees.delete(guid);
    return tree;
  }

  /**
   * A pool's disks, and its layout and members from the ZFS label of each leaf (platform 0015, devices 0006), and the
   * sides of its top-level mirror no leaf was read of, from the same label (devices 0007); `complete` when every leaf
   * gave a label of the pool.
   */
  private async readTree(guid: string, { vdevs, hasAuxiliaryVdevs }: ParsedPoolTree): Promise<{ tree: PoolTree; complete: boolean }> {
    const members: PoolMember[] = [];
    // Every leaf a label was read of, file-backed ones too, which make no member.
    const present = new Set<string>();
    let layoutLabel: ZfsLabel | null = null;
    let complete = true;
    for (const vdev of vdevs) {
      const leaf = await this.readLeafLabel(guid, vdev);
      if (leaf === null) {
        complete = false;
        continue;
      }
      present.add(leaf.label.vdevGuid);
      if (layoutLabel === null && !leaf.label.topLevel.isLog) layoutLabel = leaf.label;
      if (leaf.member !== null) members.push(leaf.member);
    }
    let layout: PoolLayout = layoutLabel === null ? "other" : layoutFromLabel(layoutLabel, { hasAuxiliaryVdevs });
    // Devices 0006: the sides of a Mirror are on different disks, and so are the old and new leaf of a side being
    // replaced, which makes three members.
    if (layout === "mirror" && new Set(members.map((member) => member.disk)).size !== members.length) layout = "other";
    const absentMembers = layoutLabel === null ? [] : absentMirrorChildren(layoutLabel, present);
    return { tree: { devices: await resolveParentDisks(vdevs, this.blockDevices), layout, members, absentMembers }, complete };
  }

  /**
   * The label of one leaf, with this pool's GUID, read-only (`zdb -l`), and the member it makes when the leaf is a block
   * device. `zpool import` names a Whole disk's leaf by its disk (`sdb`) while the label is on the partition ZFS made, so
   * a disk's partitions are read too when the disk itself has no label of the pool. A file-backed leaf gives a label
   * and no member; what holds no label of this pool gives nothing.
   */
  private async readLeafLabel(guid: string, vdev: string): Promise<{ label: ZfsLabel; member: PoolMember | null } | null> {
    const name = await resolveBlockDevice(vdev, this.blockDevices);
    if (name === null) {
      if (!path.isAbsolute(vdev)) return null;
      const label = await this.readLabel(vdev);
      return label?.poolGuid === guid ? { label, member: null } : null;
    }
    const candidates = (await isPartition(name, this.blockDevices)) ? [name] : [name, ...(await partitionsOf(name, this.blockDevices))];
    for (const candidate of candidates) {
      const label = await this.readLabel(path.join(this.blockDevices.devRoot ?? "/dev", candidate));
      if (label?.poolGuid !== guid) continue;
      const partition = !label.wholeDisk && (await isPartition(candidate, this.blockDevices)) ? candidate : null;
      return {
        label,
        member: {
          vdevGuid: label.vdevGuid,
          disk: await parentDisk(candidate, this.blockDevices),
          partitionUuid: partition === null ? null : await partitionUuidOf(partition, this.blockDevices),
          partitionNumber: partition === null ? null : await partitionNumberOf(partition, this.blockDevices),
          wholeDisk: label.wholeDisk,
        },
      };
    }
    return null;
  }

  /**
   * `zdb -l <device>`, read-only. A device without a readable label makes zdb fail, and a hung one times out; either is
   * no label, not an error, so one bad device doesn't fail the whole listing.
   */
  private async readLabel(device: string): Promise<ZfsLabel | null> {
    try {
      const { exitCode, stdout } = await this.runner.run(["zdb", "-l", device], { timeoutMs: ZDB_LABEL_TIMEOUT_MS });
      return exitCode === 0 ? parseZdbLabel(stdout) : null;
    } catch (error) {
      if (error instanceof CommandTimedOut) return null;
      throw error;
    }
  }

  async importPool(guid: string, options?: ImportPoolOptions): Promise<void> {
    await this.execute(["zpool", "import", ...importPoolArguments(options), ...this.searchArgs(), guid], ZFS_POOL_TIMEOUT_MS);
  }

  async exportPool(pool: string): Promise<void> {
    await this.execute(["zpool", "export", pool], ZFS_POOL_TIMEOUT_MS);
  }

  /**
   * `zpool create -o ashift=12 -O compression=lz4 -O atime=off <name> <device>`, never `-f`, so a device with a label,
   * a file system or in use makes ZFS refuse it; then the new pool as `listImportedPools` reads it.
   */
  async createPool({ name, devices: [device] }: NewPool): Promise<ImportedPool> {
    assertPoolName(name);
    assertDeviceRef(device);
    await this.execute(
      ["zpool", "create", "-o", "ashift=12", "-O", "compression=lz4", "-O", "atime=off", name, device],
      ZFS_POOL_TIMEOUT_MS,
    );
    const created = (await this.listImportedPools()).find((pool) => pool.name === name);
    if (created === undefined) throw new ZfsOperationFailed("not-found", `Pool ${name} was created but isn't listed as imported.`);
    return created;
  }

  /** `zpool destroy <name>`, never `-f`, so a busy mount makes it fail. */
  async destroyPool(pool: string): Promise<void> {
    assertExistingPoolName(pool);
    await this.execute(["zpool", "destroy", pool], ZFS_POOL_TIMEOUT_MS);
  }

  /** `zpool attach <pool> <guid> <ref>`, never `-f`; then the new leaf's vdev GUID from the pool's status. */
  async attachMirrorDevice(pool: string, existingMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }> {
    return this.addLeaf("attach", pool, existingMember, newDevice);
  }

  /** `zpool replace <pool> <guid> <ref>`, never `-f`; then the new leaf's vdev GUID from the pool's status. */
  async replaceMirrorDevice(pool: string, oldMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }> {
    return this.addLeaf("replace", pool, oldMember, newDevice);
  }

  /**
   * Runs `zpool attach` or `zpool replace` on a leaf named by its vdev GUID, which names a missing leaf too, and finds
   * the new leaf in the status read after: the present leaf whose kernel name is the one `newDevice` resolves to, or a
   * partition of it, as ZFS partitions a Whole disk it is given.
   */
  private async addLeaf(
    command: "attach" | "replace",
    pool: string,
    member: MemberRef,
    newDevice: DeviceRef,
  ): Promise<{ readonly vdevGuid: string }> {
    assertExistingPoolName(pool);
    assertMemberRef(member);
    assertDeviceRef(newDevice);
    await this.execute(["zpool", command, pool, member, newDevice], ZFS_POOL_TIMEOUT_MS);
    const target = await this.kernelNameOf(newDevice);
    const { leaves } = await this.readStatus(pool);
    const found: string[] = [];
    if (target !== null) {
      for (const { leaf, vdevGuid } of leaves) {
        if (leaf.missing || leaf.replacing === "old") continue;
        const name = await resolveBlockDevice(leaf.name, this.blockDevices);
        if (name !== null && (name === target || (await parentDisk(name, this.blockDevices)) === target)) found.push(vdevGuid);
      }
    }
    const [vdevGuid] = found;
    if (vdevGuid === undefined || found.length > 1) {
      throw new ZfsOperationFailed("unknown", `${newDevice} was added to pool ${pool} but its status doesn't show it as one leaf.`);
    }
    return { vdevGuid };
  }

  /** The kernel name (`sdd1`) a stable path resolves to, read under the adapter's `/dev`; null when it resolves to none. */
  private async kernelNameOf(device: DeviceRef): Promise<string | null> {
    const devRoot = this.blockDevices.devRoot ?? "/dev";
    return resolveBlockDevice(path.join(devRoot, path.relative("/dev", device)), this.blockDevices);
  }

  /**
   * `zpool status -P -L -p` gives each leaf's path, state, error counts and side of a `replacing` vdev, and
   * `zpool status -g -p` the same tree with vdev GUIDs for names; the two are zipped by position (platform 0015).
   */
  async poolStatus(pool: string): Promise<PoolStatus> {
    const { leaves, state, scan, dataErrors, message } = await this.readStatus(pool);
    const members: PoolStatusMember[] = [];
    for (const { leaf, vdevGuid } of leaves) {
      const { readErrors, writeErrors, checksumErrors, state: leafState, replacing } = leaf;
      members.push({ vdevGuid, device: await this.leafDevice(leaf), state: leafState, readErrors, writeErrors, checksumErrors, replacing });
    }
    return { state, members, scan, dataErrors, message };
  }

  /**
   * Both status trees, each leaf of the `-P -L` one with the vdev GUID at its position in the `-g` one. The tree can
   * change between the two reads, such as when a replace's resilver ends and ZFS detaches the old leaf, so trees that
   * disagree are read again, up to `STATUS_READ_ATTEMPTS` times.
   */
  private async readStatus(pool: string) {
    for (let attempt = 1; attempt <= STATUS_READ_ATTEMPTS; attempt++) {
      const byPath = parsePoolStatus(await this.execute(["zpool", "status", "-P", "-L", "-p", pool]));
      const byGuid = parsePoolStatus(await this.execute(["zpool", "status", "-g", "-p", pool]));
      if (byPath.leaves.length === byGuid.leaves.length) {
        const leaves = byPath.leaves.map((leaf, index) => ({ leaf, vdevGuid: byGuid.leaves[index]?.name ?? "" }));
        return { ...byPath, leaves };
      }
    }
    throw new ZfsOperationFailed("unknown", `The devices of pool ${pool} kept changing while its status was read.`);
  }

  /** A leaf's disk (`sdb`), or its path when it is a file; null when its device is gone. */
  private async leafDevice(leaf: ParsedStatusLeaf): Promise<string | null> {
    if (leaf.missing) return null;
    const name = await resolveBlockDevice(leaf.name, this.blockDevices);
    if (name !== null) return parentDisk(name, this.blockDevices);
    return path.isAbsolute(leaf.name) ? leaf.name : null;
  }

  // While a pool resilvers, both fail with "currently resilvering", classified `busy`: ZFS never cancels a resilver here.
  async startScrub(pool: string): Promise<void> {
    await this.executeAccepting(["zpool", "scrub", pool], /currently scrubbing|already scrubbing/i);
  }

  async stopScrub(pool: string): Promise<void> {
    await this.executeAccepting(["zpool", "scrub", "-s", pool], /no active scrub/i);
  }

  /** Runs a command whose failure with this message means the state asked for is already there. */
  private async executeAccepting(argv: readonly string[], already: RegExp): Promise<void> {
    try {
      await this.execute(argv);
    } catch (error) {
      if (error instanceof ZfsOperationFailed && already.test(error.message)) return;
      throw error;
    }
  }

  async listDatasets(pool: string): Promise<Dataset[]> {
    return parseDatasets(await this.execute(["zfs", "list", "-Hp", "-r", "-t", DATASET_TYPES, "-o", DATASET_COLUMNS, pool]));
  }

  async mountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "mount", name]);
  }

  async unmountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "unmount", name]);
  }

  /**
   * `zfs create [-o property=value …] <name>`: never `-p`, so a missing parent fails instead of being made. An
   * `"inherit"` is left out, as a new dataset inherits whatever isn't set.
   */
  async createDataset(name: string, properties: DatasetPropertyChanges = {}): Promise<void> {
    assertPropertyValues(name, properties);
    const set = propertyChangeEntries(properties).filter(([, value]) => value !== "inherit");
    const options = zfsPropertyChanges(set).assignments.flatMap((assignment) => ["-o", assignment]);
    await this.execute(["zfs", "create", ...options, name]);
  }

  /**
   * One `zfs get` of the dataset and its parent (`getPropertiesArgv`); for a pool's root dataset, which has no parent,
   * the host's default compression as well.
   */
  async getProperties(name: string): Promise<DatasetProperties> {
    const output = await this.execute(getPropertiesArgv(name));
    return parseProperties(output, name, name.includes("/") ? null : await this.defaultCompression());
  }

  private async defaultCompression(): Promise<string> {
    this.hostDefaultCompression ??= defaultCompression(parseZfsVersion(await this.execute(["zfs", "version"])));
    return this.hostDefaultCompression;
  }

  /**
   * Checks every change first; a Dataset-only property makes it read the target's type, read-only, before anything is
   * set. Then one `zfs set` of every value and one `zfs inherit` per inherited property, never `-r`.
   */
  async setProperties(name: string, changes: DatasetPropertyChanges): Promise<void> {
    assertPropertyValues(name, changes);
    const entries = propertyChangeEntries(changes);
    if (entries.some(([property]) => !propertyAppliesTo(property, "zvol"))) {
      assertPropertiesApply(name, parseDatasetTypeValue(await this.execute(datasetTypeArgv(name))), changes);
    }
    const { assignments, inherits } = zfsPropertyChanges(entries);
    if (assignments.length > 0) await this.execute(["zfs", "set", ...assignments, name]);
    for (const property of inherits) await this.execute(["zfs", "inherit", property, name]);
  }

  compressionAlgorithms(): readonly string[] {
    return ZFS_COMPRESSION_ALGORITHMS;
  }

  /** `zfs create -V <bytes> [-s] <name>`: never `-p` (a missing parent fails), `-b` (ZFS picks the block size) or `-f`. */
  async createZvol(name: string, sizeBytes: number, { sparse }: { readonly sparse: boolean }): Promise<void> {
    assertZvolSize(name, sizeBytes);
    await this.execute(["zfs", "create", "-V", String(sizeBytes), ...(sparse ? ["-s"] : []), name]);
  }

  /** Reads the target's type, read-only, then `zfs set volsize=<bytes> <name>`; a filesystem is refused before the set. */
  async resizeZvol(name: string, sizeBytes: number): Promise<void> {
    assertZvolSize(name, sizeBytes);
    if (parseDatasetTypeValue(await this.execute(datasetTypeArgv(name))) !== "zvol") {
      throw new InvalidDatasetTarget(name, "is not a zvol");
    }
    await this.execute(["zfs", "set", `volsize=${sizeBytes}`, name]);
  }

  /** `zfs rename <name> <newName>`: never `-f` (a busy mount fails), `-r` or `-p` (a missing parent fails). */
  async renameDataset(name: string, newName: string): Promise<void> {
    await this.execute(["zfs", "rename", name, newName]);
  }

  /**
   * Always a dry run first, typed by a listing of the tree (`destroyCandidateTypesArgv`), then for a real destroy
   * `zfs destroy -r <name>`: never `-R` (a clone elsewhere makes it fail) or `-f` (a busy mount makes it fail). A ZFS
   * failure at any step answers `ok: false` with ZFS's message and nothing listed.
   */
  async destroy(name: string, { dryRun }: { readonly dryRun: boolean }): Promise<DestroyOutcome> {
    assertDestroyTarget(name);
    try {
      const types = await this.execute(destroyCandidateTypesArgv(name));
      const plan = parseDatasetDestroyPlan(await this.execute(["zfs", "destroy", "-r", "-nvp", name]), types);
      if (!dryRun) await this.execute(["zfs", "destroy", "-r", name], ZFS_POOL_TIMEOUT_MS);
      return { ...plan, ok: true, message: null };
    } catch (error) {
      if (!(error instanceof ZfsOperationFailed)) throw error;
      return { candidates: [], reclaimBytes: 0, ok: false, message: error.message };
    }
  }

  async clearLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    await this.execute(["zpool", "labelclear", "-f", device]);
  }

  /** `zpool labelclear` with no `-f`: ZFS clears a destroyed pool's label and refuses an active or exported one. */
  async clearDestroyedPoolLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    await this.execute(["zpool", "labelclear", device]);
  }

  /** `zdb -l <device>`, read-only: a device with no label zdb can read, or one that hangs, has none. */
  async readDeviceLabel(device: DeviceRef): Promise<DeviceLabel | null> {
    assertDeviceRef(device);
    const label = await this.readLabel(device);
    return label === null ? null : { poolName: label.poolName, poolGuid: label.poolGuid, state: label.state, wholeDisk: label.wholeDisk };
  }
}

/** `zpool import`'s options: `-f` when forced, `-o readonly=on` when read-only, never both (devices 0012). */
export function importPoolArguments(options?: ImportPoolOptions): string[] {
  if (options === undefined) return [];
  return "readOnly" in options ? ["-o", "readonly=on"] : ["-f"];
}
