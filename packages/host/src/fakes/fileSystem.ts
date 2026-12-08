import { InvalidDatasetTarget, PoolInUseElsewhere } from "../errors.ts";
import {
  assertDestroyTarget,
  assertDeviceRef,
  assertExistingPoolName,
  assertMemberRef,
  assertPoolName,
  assertPropertiesApply,
  assertPropertyValues,
  assertZvolSize,
  type Dataset,
  type DatasetProperties,
  type DatasetPropertyChanges,
  type DestroyCandidate,
  type DestroyOutcome,
  type DeviceLabel,
  type DeviceRef,
  type FileSystemPort,
  type ImportablePool,
  type ImportedPool,
  type ImportPoolOptions,
  type MemberRef,
  type NewPool,
  type PoolMember,
  type PoolStatus,
  type PoolStatusMember,
} from "../ports/fileSystem.ts";
import { ZFS_COMPRESSION_ALGORITHMS, ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import type { FakeDiskPreparation } from "./diskPreparation.ts";
import { FailureInjector } from "./failure.ts";
import {
  FAKE_POOL_ALLOCATED_BYTES,
  FAKE_POOL_FREE_BYTES,
  FAKE_POOL_SIZE_BYTES,
  failure,
  fullName,
  invalidDatasetName,
  isInTree,
  mountpointOf,
  mountsOnImport,
  parentOf,
  poolOf,
  propertiesOf,
  propertyOf,
  withChanges,
  type FakeDataset,
  type FakePool,
  type FakeZfsState,
} from "./zfsState.ts";

const failedDestroy = (message: string): DestroyOutcome => ({ candidates: [], reclaimBytes: 0, ok: false, message });

/** The `FileSystemPort` view of a `FakeZfsHost`: pools, datasets and mounting. */
export class FakeFileSystem implements FileSystemPort {
  readonly failures = new FailureInjector();
  readonly partitionType = ZFS_PARTITION_TYPE;
  /** Each device whose labels were cleared, in order. */
  readonly clearedLabels: DeviceRef[] = [];
  private readonly state: FakeZfsState;
  private readonly devices: FakeDiskPreparation | null;

  /** `devices` are the disks `createPool` makes pools on; without them, every device is missing. */
  constructor(state: FakeZfsState, devices: FakeDiskPreparation | null = null) {
    this.state = state;
    this.devices = devices;
  }

  async listImportablePools(): Promise<ImportablePool[]> {
    this.failures.check("listImportablePools");
    return [...this.state.pools.values()]
      .filter((pool) => !pool.imported)
      .map(({ name, guid, heldElsewhere, devices, layout, members, absentMembers }) => ({
        name,
        guid,
        state: "ONLINE",
        heldElsewhere,
        devices,
        layout,
        members: [...members],
        absentMembers: [...absentMembers],
      }));
  }
  async listImportedPools(): Promise<ImportedPool[]> {
    this.failures.check("listImportedPools");
    return [...this.state.pools.values()].filter((pool) => pool.imported).map(importedPoolOf);
  }
  async importPool(guid: string, options?: ImportPoolOptions): Promise<void> {
    this.failures.check("importPool");
    const pool = [...this.state.pools.values()].find((candidate) => candidate.guid === guid && !candidate.imported);
    if (!pool) throw failure("not-found", `cannot import '${guid}': no such pool available`);
    const force = options !== undefined && "force" in options;
    if (pool.heldElsewhere && !force) {
      throw new PoolInUseElsewhere(`cannot import '${pool.name}': pool was previously in use from another system.`);
    }
    pool.heldElsewhere = false;
    pool.imported = true;
    this.devices?.setLabelState(pool.guid, "active");
    pool.readOnly = options !== undefined && "readOnly" in options;
    for (const [name, dataset] of pool.datasets) dataset.mounted = mountsOnImport(pool.datasets, name);
  }
  async exportPool(name: string): Promise<void> {
    this.failures.check("exportPool");
    const pool = this.state.requireImportedPool(name);
    for (const dataset of pool.datasets.values()) dataset.mounted = false;
    pool.imported = false;
    pool.readOnly = false;
    this.devices?.setLabelState(pool.guid, "exported");
  }
  /**
   * An imported Single pool on the device, its root with `compression=lz4` and `atime=off`, and the device marked a
   * `zfs_member` of it. Refuses as `zpool create` without `-f` does: a name taken, a device that isn't there, and one
   * with a partition table, a file system or a pool's label on it.
   */
  async createPool({ name, devices: [device] }: NewPool): Promise<ImportedPool> {
    assertPoolName(name);
    assertDeviceRef(device);
    this.failures.check("createPool");
    if (this.state.pools.has(name)) throw failure("exists", `cannot create '${name}': pool already exists`);
    const target = this.devices?.resolveRef(device) ?? null;
    if (this.devices === null || target === null) throw failure("not-found", `cannot open '${device}': no such device in /dev`);
    if (target.inUse) {
      throw failure(
        "unknown",
        `invalid vdev specification\nuse '-f' to override the following errors:\n${device} contains a filesystem or a partition table`,
      );
    }
    const { disk, partitionUuid, partitionNumber } = target;
    const datasets = new Map<string, FakeDataset>();
    const pool: FakePool = {
      name,
      guid: this.state.nextGuid(),
      imported: true,
      readOnly: false,
      heldElsewhere: false,
      devices: [disk],
      layout: "single",
      members: [{ vdevGuid: this.state.nextGuid(), disk, partitionUuid, partitionNumber, wholeDisk: partitionNumber === null }],
      absentMembers: [],
      replacements: [],
      datasets,
      scan: null,
    };
    const root: FakeDataset = {
      type: "filesystem",
      mounted: false,
      local: { compression: "lz4", accessTime: false },
      canMount: "on",
      encrypted: false,
      usedBytes: 0,
      sizeBytes: null,
      sparse: null,
    };
    datasets.set(name, root);
    root.mounted = mountsOnImport(datasets, name);
    this.state.pools.set(name, pool);
    this.devices.setPoolSignature(device, name, pool.guid);
    return importedPoolOf(pool);
  }

  /**
   * Drops an imported pool with its datasets, snapshots and clones; its device keeps the `zfs_member` label, its state
   * now destroyed, as in ZFS.
   */
  async destroyPool(name: string): Promise<void> {
    assertExistingPoolName(name);
    this.failures.check("destroyPool");
    this.state.refuseIfReadOnly(name, `cannot destroy '${name}'`);
    const pool = this.state.requireImportedPool(name);
    this.state.pools.delete(name);
    this.devices?.setLabelState(pool.guid, "destroyed");
    for (const snapshot of this.state.snapshotsOf(name)) this.state.snapshots.splice(this.state.snapshots.indexOf(snapshot), 1);
    for (const clone of this.state.clones.keys()) if (poolOf(clone) === name) this.state.clones.delete(clone);
  }

  /**
   * Attaches the device to a present leaf as `zpool attach` without `-f` does, its new leaf with a new vdev GUID and the
   * device marked a `zfs_member` of the pool: a Single pool becomes a two-way mirror, a mirror a wider one (`other`),
   * and a resilver starts. Refuses an unknown pool, a leaf it doesn't have or that is missing or being replaced, and a
   * device that isn't there or is in use, as `createPool` does.
   */
  async attachMirrorDevice(name: string, existingMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }> {
    assertExistingPoolName(name);
    assertMemberRef(existingMember);
    assertDeviceRef(newDevice);
    this.failures.check("attachMirrorDevice");
    this.state.refuseIfReadOnly(name, `cannot attach ${newDevice} to ${existingMember}`);
    const pool = this.state.requireImportedPool(name);
    const command = `cannot attach ${newDevice} to ${existingMember}`;
    if (!pool.members.some((member) => member.vdevGuid === existingMember)) {
      throw failure(
        "unknown",
        `${command}: ${pool.absentMembers.includes(existingMember) ? "device is unavailable" : "no such device in pool"}`,
      );
    }
    if (isReplacing(pool, existingMember)) throw failure("unknown", `${command}: can only attach to mirrors and top-level disks`);
    const member = this.newMember(name, newDevice);
    pool.members = [...pool.members, member];
    if (!pool.devices.includes(member.disk)) pool.devices = [...pool.devices, member.disk];
    pool.layout = pool.layout === "single" ? "mirror" : "other";
    this.state.startResilver(pool);
    return { vdevGuid: member.vdevGuid };
  }

  /**
   * Replaces a present or missing leaf as `zpool replace` without `-f` does: the new leaf, with a new vdev GUID and the
   * device marked a `zfs_member` of the pool, joins the old one in a `replacing` vdev and a resilver starts; the old
   * leaf leaves when it finishes (`FakeZfsHost.finishResilver`). Refuses as `attachMirrorDevice` does.
   */
  async replaceMirrorDevice(name: string, oldMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }> {
    assertExistingPoolName(name);
    assertMemberRef(oldMember);
    assertDeviceRef(newDevice);
    this.failures.check("replaceMirrorDevice");
    this.state.refuseIfReadOnly(name, `cannot replace ${oldMember} with ${newDevice}`);
    const pool = this.state.requireImportedPool(name);
    const present = pool.members.some((member) => member.vdevGuid === oldMember);
    const missing = pool.absentMembers.includes(oldMember);
    if (!present && !missing) throw failure("unknown", `cannot replace ${oldMember} with ${newDevice}: no such device in pool`);
    if (isReplacing(pool, oldMember)) throw failure("unknown", `cannot replace ${oldMember} with ${newDevice}: already being replaced`);
    const member = this.newMember(name, newDevice);
    pool.members = [...pool.members, member];
    // A label shows a `replacing` vdev with a leaf present as present: its missing old leaf leaves the absent ones.
    pool.absentMembers = pool.absentMembers.filter((guid) => guid !== oldMember);
    if (!pool.devices.includes(member.disk)) pool.devices = [...pool.devices, member.disk];
    pool.replacements.push({ oldVdevGuid: oldMember, newVdevGuid: member.vdevGuid, oldMissing: missing, layoutAfter: pool.layout });
    // A Single pool's top-level vdev is the `replacing` one meanwhile, which no layout but `other` is.
    if (pool.layout === "single") pool.layout = "other";
    this.state.startResilver(pool);
    return { vdevGuid: member.vdevGuid };
  }

  /** A new leaf on the device, which must be there and unused; the device is marked a `zfs_member` of the pool. */
  private newMember(pool: string, device: DeviceRef): PoolMember {
    const target = this.devices?.resolveRef(device) ?? null;
    if (this.devices === null || target === null) throw failure("not-found", `cannot open '${device}': no such device in /dev`);
    if (target.inUse) {
      throw failure(
        "unknown",
        `invalid vdev specification\nuse '-f' to override the following errors:\n${device} contains a filesystem or a partition table`,
      );
    }
    this.devices.setPoolSignature(device, pool, this.state.requireImportedPool(pool).guid);
    const { disk, partitionUuid, partitionNumber } = target;
    return { vdevGuid: this.state.nextGuid(), disk, partitionUuid, partitionNumber, wholeDisk: partitionNumber === null };
  }

  /**
   * One member per seeded member with its vdev GUID and disk, online, and the pool's scan; a mirror's absent side is
   * unavailable with no device, and the pool degraded. A leaf being replaced is followed by its new leaf, `"old"` and
   * `"new"`, a missing one unavailable after the absent sides.
   */
  async poolStatus(name: string): Promise<PoolStatus> {
    this.failures.check("poolStatus");
    const pool = this.state.requireImportedPool(name);
    const errors = { readErrors: 0, writeErrors: 0, checksumErrors: 0 };
    const byGuid = new Map(pool.members.map((member) => [member.vdevGuid, member]));
    const newLeaves = new Set(pool.replacements.map((replacement) => replacement.newVdevGuid));
    const present = (vdevGuid: string, replacing: PoolStatusMember["replacing"]): PoolStatusMember[] => {
      const member = byGuid.get(vdevGuid);
      return member === undefined ? [] : [{ vdevGuid, device: member.disk, state: "online", ...errors, replacing }];
    };
    const missing = (vdevGuid: string, replacing: PoolStatusMember["replacing"]): PoolStatusMember => ({
      vdevGuid,
      device: null,
      state: "unavailable",
      ...errors,
      replacing,
    });
    const members: PoolStatusMember[] = [];
    for (const { vdevGuid } of pool.members) {
      if (newLeaves.has(vdevGuid)) continue;
      const replacement = pool.replacements.find((candidate) => candidate.oldVdevGuid === vdevGuid);
      members.push(...present(vdevGuid, replacement === undefined ? null : "old"));
      if (replacement !== undefined) members.push(...present(replacement.newVdevGuid, "new"));
    }
    members.push(...pool.absentMembers.map((vdevGuid) => missing(vdevGuid, null)));
    for (const replacement of pool.replacements.filter((candidate) => candidate.oldMissing)) {
      members.push(missing(replacement.oldVdevGuid, "old"), ...present(replacement.newVdevGuid, "new"));
    }
    return {
      state: isDegraded(pool) ? "degraded" : "online",
      members,
      scan: pool.scan === null ? null : { ...pool.scan },
      dataErrors: 0,
      message: null,
    };
  }
  async startScrub(name: string): Promise<void> {
    this.failures.check("startScrub");
    this.state.refuseIfReadOnly(name, `cannot scrub ${name}`);
    const pool = this.state.requireImportedPool(name);
    if (pool.scan?.state === "running") {
      if (pool.scan.kind === "resilver") throw failure("busy", `cannot scrub ${name}: currently resilvering`);
      return;
    }
    pool.scan = {
      kind: "scrub",
      state: "running",
      progress: 0,
      startedAt: this.state.now(),
      finishedAt: null,
      bytesRepaired: 0,
      errors: 0,
    };
  }
  async stopScrub(name: string): Promise<void> {
    this.failures.check("stopScrub");
    const pool = this.state.requireImportedPool(name);
    if (pool.scan?.state !== "running") return;
    if (pool.scan.kind === "resilver") throw failure("busy", `cannot cancel scrubbing ${name}: currently resilvering`);
    pool.scan = { ...pool.scan, state: "canceled", finishedAt: this.state.now() };
  }
  async listDatasets(name: string): Promise<Dataset[]> {
    this.failures.check("listDatasets");
    const pool = this.state.requireImportedPool(name);
    return [...pool.datasets]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([datasetName, dataset]) => ({
        name: datasetName,
        type: dataset.type,
        mounted: dataset.mounted,
        mountpoint: mountpointOf(pool.datasets, datasetName),
        canMount: dataset.canMount,
        encrypted: dataset.encrypted,
        usedBytes: this.usedBytesOf(pool, datasetName),
        availableBytes: FAKE_POOL_FREE_BYTES,
        compression: propertyOf(pool.datasets, datasetName, "compression"),
        quotaBytes: dataset.type === "zvol" ? null : propertyOf(pool.datasets, datasetName, "quotaBytes"),
        readOnly: propertyOf(pool.datasets, datasetName, "readOnly"),
        sizeBytes: dataset.sizeBytes,
        sparse: dataset.sparse,
      }));
  }

  /** `used`: the own bytes of the dataset and every dataset below it, and of their snapshots. */
  private usedBytesOf(pool: FakePool, name: string): number {
    let used = 0;
    for (const [candidate, dataset] of pool.datasets) if (isInTree(candidate, name)) used += dataset.usedBytes;
    for (const snapshot of this.state.snapshots) if (isInTree(snapshot.dataset, name)) used += snapshot.usedBytes;
    return used;
  }

  /**
   * A filesystem with the given properties set and every other inherited from its parent, which must exist; mounted
   * when its mountpoint lets it.
   */
  async createDataset(name: string, properties: DatasetPropertyChanges = {}): Promise<void> {
    assertPropertyValues(name, properties);
    this.failures.check("createDataset");
    this.state.refuseIfReadOnly(poolOf(name), `cannot create '${name}'`);
    const invalid = invalidDatasetName(name);
    if (invalid !== null) throw failure("unknown", `cannot create '${name}': ${invalid}`);
    const pool = this.state.pools.get(poolOf(name));
    if (!pool?.imported) throw failure("not-found", `cannot create '${name}': no such pool '${poolOf(name)}'`);
    const parentName = parentOf(name);
    if (parentName === null) throw failure("unknown", `cannot create '${name}': missing dataset name`);
    if (pool.datasets.has(name)) throw failure("exists", `cannot create '${name}': dataset already exists`);
    const parent = pool.datasets.get(parentName);
    if (parent === undefined) throw failure("not-found", `cannot create '${name}': parent does not exist`);
    if (parent.type !== "filesystem") throw failure("unknown", `cannot create '${name}': parent is not a filesystem`);
    const created: FakeDataset = {
      type: "filesystem",
      mounted: false,
      local: withChanges({}, properties),
      canMount: "on",
      encrypted: parent.encrypted,
      usedBytes: 0,
      sizeBytes: null,
      sparse: null,
    };
    pool.datasets.set(name, created);
    created.mounted = mountsOnImport(pool.datasets, name);
  }

  /**
   * A zvol of `sizeBytes` under an existing filesystem; thick unless `sparse`, which needs the pool's free space for
   * its whole size, as ZFS reserves it, and fails with `out of space` otherwise.
   */
  async createZvol(name: string, sizeBytes: number, { sparse }: { readonly sparse: boolean }): Promise<void> {
    assertZvolSize(name, sizeBytes);
    this.failures.check("createZvol");
    this.state.refuseIfReadOnly(poolOf(name), `cannot create '${name}'`);
    const invalid = invalidDatasetName(name);
    if (invalid !== null) throw failure("unknown", `cannot create '${name}': ${invalid}`);
    const pool = this.state.pools.get(poolOf(name));
    if (!pool?.imported) throw failure("not-found", `cannot create '${name}': no such pool '${poolOf(name)}'`);
    const parentName = parentOf(name);
    if (parentName === null) throw failure("unknown", `cannot create '${name}': missing dataset name`);
    if (pool.datasets.has(name)) throw failure("exists", `cannot create '${name}': dataset already exists`);
    const parent = pool.datasets.get(parentName);
    if (parent === undefined) throw failure("not-found", `cannot create '${name}': parent does not exist`);
    if (parent.type !== "filesystem") throw failure("not-found", `cannot create '${name}': parent is not a filesystem`);
    if (!sparse && sizeBytes > FAKE_POOL_FREE_BYTES) throw failure("unknown", `cannot create '${name}': out of space`);
    pool.datasets.set(name, {
      type: "zvol",
      mounted: false,
      local: {},
      canMount: null,
      encrypted: parent.encrypted,
      usedBytes: 0,
      sizeBytes,
      sparse,
    });
  }

  /** Sets a zvol's `volsize`; a thick zvol growing by more than the pool's free space fails with `out of space`. */
  async resizeZvol(name: string, sizeBytes: number): Promise<void> {
    assertZvolSize(name, sizeBytes);
    this.failures.check("resizeZvol");
    this.state.refuseIfReadOnly(poolOf(name), `cannot set property for '${name}'`);
    const zvol = this.state.findDataset(name);
    if (zvol === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (zvol.type !== "zvol" || zvol.sizeBytes === null) throw new InvalidDatasetTarget(name, "is not a zvol");
    if (zvol.sparse === false && sizeBytes - zvol.sizeBytes > FAKE_POOL_FREE_BYTES) {
      throw failure("unknown", `cannot set property for '${name}': out of space`);
    }
    zvol.sizeBytes = sizeBytes;
  }

  async getProperties(name: string): Promise<DatasetProperties> {
    this.failures.check("getProperties");
    const pool = this.state.pools.get(poolOf(name));
    if (pool === undefined || this.state.findDataset(name) === undefined) {
      throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    }
    return propertiesOf(pool.datasets, name);
  }

  /**
   * Checks every change before changing anything, then sets the dataset's own values. A mountpoint change moves the
   * filesystems that inherit it, as ZFS remounts them: each whose mountpoint changed is mounted again at the new one
   * when it was mounted or mounts by itself, and unmounted when it has none.
   */
  async setProperties(name: string, changes: DatasetPropertyChanges): Promise<void> {
    assertPropertyValues(name, changes);
    this.failures.check("setProperties");
    this.state.refuseIfReadOnly(poolOf(name), `cannot set property for '${name}'`);
    const pool = this.state.pools.get(poolOf(name));
    const dataset = this.state.findDataset(name);
    if (pool === undefined || dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    assertPropertiesApply(name, dataset.type, changes);
    const tree = [...pool.datasets.keys()].filter((candidate) => isInTree(candidate, name));
    const before = new Map(tree.map((candidate) => [candidate, mountpointOf(pool.datasets, candidate)]));
    dataset.local = withChanges(dataset.local, changes);
    for (const candidate of tree) {
      const moved = pool.datasets.get(candidate);
      const mountpoint = mountpointOf(pool.datasets, candidate);
      if (moved === undefined || mountpoint === before.get(candidate)) continue;
      moved.mounted = mountpoint !== null && (moved.mounted || moved.canMount === "on");
    }
  }

  compressionAlgorithms(): readonly string[] {
    return ZFS_COMPRESSION_ALGORITHMS;
  }

  /**
   * Moves the dataset, its children and their snapshots to the new name in the same pool; an inherited mountpoint
   * follows the new name, and clones keep their origins. Refuses as ZFS does: a new name taken, a missing parent, a
   * new name in another pool or below the dataset itself.
   */
  async renameDataset(name: string, newName: string): Promise<void> {
    this.failures.check("renameDataset");
    this.state.refuseIfReadOnly(poolOf(name), `cannot rename '${name}'`);
    const pool = this.state.pools.get(poolOf(name));
    const source = this.state.findDataset(name);
    if (pool === undefined || source === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    const invalid = invalidDatasetName(newName);
    if (invalid !== null) throw failure("unknown", `cannot rename to '${newName}': ${invalid}`);
    if (parentOf(name) === null || parentOf(newName) === null) {
      throw failure("unknown", `cannot rename to '${newName}': a pool's root dataset can't be renamed`);
    }
    if (poolOf(newName) !== poolOf(name)) throw failure("unknown", `cannot rename to '${newName}': datasets must be within same pool`);
    if (pool.datasets.has(newName)) throw failure("exists", `cannot rename to '${newName}': dataset already exists`);
    if (isInTree(newName, name)) {
      throw failure("unknown", `cannot rename to '${newName}': New dataset name cannot be a descendant of current dataset name`);
    }
    const newParent = pool.datasets.get(parentOf(newName) ?? "");
    if (newParent === undefined) throw failure("not-found", `cannot rename to '${newName}': parent does not exist`);
    if (newParent.type !== "filesystem") throw failure("unknown", `cannot rename to '${newName}': parent is not a filesystem`);

    const renamed = (dataset: string) => (isInTree(dataset, name) ? `${newName}${dataset.slice(name.length)}` : dataset);
    const moving = [...pool.datasets].filter(([candidate]) => isInTree(candidate, name));
    for (const [oldName] of moving) pool.datasets.delete(oldName);
    for (const [oldName, dataset] of moving) pool.datasets.set(renamed(oldName), dataset);
    // An inherited mountpoint follows the new name; one that is now none unmounts.
    for (const [oldName, dataset] of moving) if (mountpointOf(pool.datasets, renamed(oldName)) === null) dataset.mounted = false;
    for (const [index, snapshot] of this.state.snapshots.entries()) {
      if (isInTree(snapshot.dataset, name)) this.state.snapshots[index] = { ...snapshot, dataset: renamed(snapshot.dataset) };
    }
    const clones = [...this.state.clones].map(([clone, origin]) => {
      const at = origin.lastIndexOf("@");
      return [renamed(clone), `${renamed(origin.slice(0, at))}${origin.slice(at)}`] as const;
    });
    this.state.clones.clear();
    for (const [clone, origin] of clones) this.state.clones.set(clone, origin);
  }

  /**
   * `zfs destroy -r`: the dataset or zvol, everything below it and their snapshots, deepest first. Fails, changing
   * nothing, when a clone outside the tree depends on a snapshot in it (no `-R`), and, at the real destroy only, when a
   * snapshot in it is held, as the kernel checks holds. `reclaimBytes` is the tree's `used`.
   */
  async destroy(name: string, { dryRun }: { readonly dryRun: boolean }): Promise<DestroyOutcome> {
    assertDestroyTarget(name);
    this.failures.check("destroy");
    if (!dryRun) this.state.refuseIfReadOnly(poolOf(name), `cannot destroy '${name}'`);
    const pool = this.state.pools.get(poolOf(name));
    if (pool === undefined || this.state.findDataset(name) === undefined)
      return failedDestroy(`cannot open '${name}': dataset does not exist`);
    const tree = [...pool.datasets]
      .filter(([candidate]) => isInTree(candidate, name))
      .toSorted(([a], [b]) => b.split("/").length - a.split("/").length || a.localeCompare(b));
    const snapshots = this.state.snapshots.filter((snapshot) => isInTree(snapshot.dataset, name));
    const dependents = [...this.state.clones]
      .filter(([clone, origin]) => !isInTree(clone, name) && isInTree(origin.slice(0, origin.lastIndexOf("@")), name))
      .map(([clone]) => clone);
    if (dependents.length > 0) {
      return failedDestroy(
        `cannot destroy '${name}': filesystem has dependent clones\nuse '-R' to destroy the following datasets:\n${dependents.join("\n")}`,
      );
    }
    const candidates: DestroyCandidate[] = tree.flatMap(([datasetName, dataset]: [string, FakeDataset]) => [
      ...snapshots
        .filter((snapshot) => snapshot.dataset === datasetName)
        .map((snapshot): DestroyCandidate => ({ name: fullName(snapshot), type: "snapshot" })),
      { name: datasetName, type: dataset.type },
    ]);
    const plan = { candidates, reclaimBytes: this.usedBytesOf(pool, name), ok: true, message: null };
    if (dryRun) return plan;
    const held = snapshots.find((snapshot) => snapshot.holds.size > 0);
    if (held !== undefined) return failedDestroy(`cannot destroy snapshot ${fullName(held)}: dataset is busy`);
    for (const [datasetName] of tree) pool.datasets.delete(datasetName);
    for (const snapshot of snapshots) this.state.snapshots.splice(this.state.snapshots.indexOf(snapshot), 1);
    for (const clone of this.state.clones.keys()) if (isInTree(clone, name)) this.state.clones.delete(clone);
    return plan;
  }
  async mountDataset(name: string): Promise<void> {
    this.failures.check("mountDataset");
    const dataset = this.state.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (dataset.type === "zvol") throw failure("unknown", `cannot mount '${name}': operation not applicable to datasets of this type`);
    if (dataset.canMount === "off") throw failure("unknown", `cannot mount '${name}': 'canmount' property is set to 'off'`);
    if (dataset.mounted) throw failure("unknown", `cannot mount '${name}': filesystem already mounted`);
    dataset.mounted = true;
  }
  async unmountDataset(name: string): Promise<void> {
    this.failures.check("unmountDataset");
    const dataset = this.state.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (!dataset.mounted) throw failure("unknown", `cannot unmount '${name}': not currently mounted`);
    dataset.mounted = false;
  }

  async clearLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    this.failures.check("clearLabels");
    this.devices?.clearPoolSignature(device);
    this.clearedLabels.push(device);
  }

  /** As `zpool labelclear` without `-f`: clears a destroyed pool's label and refuses any other pool's. */
  async clearDestroyedPoolLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    this.failures.check("clearDestroyedPoolLabels");
    const label = this.devices?.labelAt(device) ?? null;
    if (label !== null && label.state !== "destroyed") {
      throw failure(
        "unknown",
        `labelclear operation failed.\n\tVdev ${device} is a member (${label.state.toUpperCase()}), of pool "${label.poolName}".\n\tUse '-f' to override the following error:`,
      );
    }
    this.devices?.clearPoolSignature(device);
    this.clearedLabels.push(device);
  }

  /** The label the fake disks hold on the device: `createPool` writes it active, export, import and destroy change its state. */
  async readDeviceLabel(device: DeviceRef): Promise<DeviceLabel | null> {
    assertDeviceRef(device);
    this.failures.check("readDeviceLabel");
    return this.devices?.labelAt(device) ?? null;
  }

  /** Seeds the label `readDeviceLabel` reads on a Partition of the fake disks, such as a destroyed pool's; null for none. */
  seedDeviceLabel(device: DeviceRef, label: DeviceLabel | null): void {
    if (this.devices === null) throw new Error("This fake file system has no disks.");
    this.devices.setDeviceLabel(device, label);
  }
}

/** Whether the leaf is the old or the new one of a replacement. */
const isReplacing = (pool: FakePool, vdevGuid: string) =>
  pool.replacements.some((replacement) => replacement.oldVdevGuid === vdevGuid || replacement.newVdevGuid === vdevGuid);

/** A side gone, or a missing side being replaced until the resilver ends. */
const isDegraded = (pool: FakePool) => pool.absentMembers.length > 0 || pool.replacements.some((replacement) => replacement.oldMissing);

function importedPoolOf(pool: FakePool): ImportedPool {
  const { name, guid, devices, layout, members, absentMembers, readOnly } = pool;
  return {
    name,
    guid,
    readOnly,
    devices,
    layout,
    members: [...members],
    absentMembers: [...absentMembers],
    sizeBytes: FAKE_POOL_SIZE_BYTES,
    allocatedBytes: FAKE_POOL_ALLOCATED_BYTES,
    freeBytes: FAKE_POOL_FREE_BYTES,
    // A mirror with a side gone is degraded, as `zpool list` shows it.
    health: isDegraded(pool) ? "DEGRADED" : "ONLINE",
  };
}
