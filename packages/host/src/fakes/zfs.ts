import { PoolInUseElsewhere, ZfsOperationFailed, type ZfsFailureReason } from "../errors.ts";
import {
  HOLD_TAG,
  type CanMount,
  type Dataset,
  type DatasetSnapshot,
  type DatasetType,
  type DestroySnapshotResult,
  type DestroySnapshotsOutcome,
  type ImportablePool,
  type ImportedPool,
  type Snapshot,
  type SnapshotHold,
  type ZfsPort,
  type ZfsVersion,
} from "../ports/zfs.ts";
import { FailureInjector } from "./failure.ts";

export interface FakeDatasetSeed {
  /** Relative to the pool: `data` is `pool/data`, `data/child` is `pool/data/child`. */
  readonly name: string;
  /** Default `filesystem`. A volume is never mounted and has no mountpoint or canmount. */
  readonly type?: DatasetType;
  /** A filesystem's; default `on`. Ignored for a volume. */
  readonly canMount?: CanMount;
  /** A filesystem's; default `/<full name>`, null for `none` or `legacy`. Ignored for a volume. */
  readonly mountpoint?: string | null;
  readonly encrypted?: boolean;
}

export interface FakePoolSeed {
  readonly name: string;
  readonly guid?: string;
  /** Imported pools have their datasets mounted. Default: not imported. */
  readonly imported?: boolean;
  readonly heldElsewhere?: boolean;
  /** Kernel names of the disks under the pool, such as `sdb`. Default none. */
  readonly devices?: readonly string[];
  /** Datasets besides the root, which is always there; a seed named `""` sets the root's own mountpoint or canmount. */
  readonly datasets?: readonly FakeDatasetSeed[];
}

/** One snapshot on one dataset alone, such as an Other one (`autosnap_2026-01-01_00:00:00_daily`) on a child. */
export interface FakeSnapshotSeed {
  /** Full dataset name, such as `pool/data`. */
  readonly dataset: string;
  /** Any name, not only the app's own. */
  readonly name: string;
  readonly createdAtEpochSeconds?: number;
  readonly usedBytes?: number;
  readonly label?: string | null;
  /** Hold tags, such as `notlost` or one someone else made. */
  readonly holds?: readonly string[];
}

interface FakeDataset {
  readonly type: DatasetType;
  mounted: boolean;
  readonly mountpoint: string | null;
  readonly canMount: CanMount | null;
  readonly encrypted: boolean;
}

interface FakePool {
  readonly name: string;
  readonly guid: string;
  imported: boolean;
  heldElsewhere: boolean;
  readonly devices: readonly string[];
  readonly datasets: Map<string, FakeDataset>;
}

interface FakeSnapshot {
  readonly dataset: string;
  readonly name: string;
  readonly createdAtEpochSeconds: number;
  readonly usedBytes: number;
  readonly label: string | null;
  readonly holds: Map<string, string>;
}

const poolOf = (dataset: string) => dataset.split("/", 1)[0] ?? dataset;
const fullName = (snapshot: { readonly dataset: string; readonly name: string }) => `${snapshot.dataset}@${snapshot.name}`;
/** Whether a filesystem mounts by itself on import. */
const mountsOnImport = (dataset: FakeDataset) => dataset.type === "filesystem" && dataset.canMount === "on" && dataset.mountpoint !== null;

function failure(reason: ZfsFailureReason, message: string): ZfsOperationFailed {
  return new ZfsOperationFailed(reason, message);
}

/** In-memory ZFS host. Messages copy OpenZFS's own so `reason` classification matches the real adapter. */
export class FakeZfsPort implements ZfsPort {
  readonly failures = new FailureInjector();
  private readonly pools = new Map<string, FakePool>();
  private readonly snapshots: FakeSnapshot[] = [];
  /** Clone dataset name to the `dataset@snapshot` it came from. */
  private readonly clones = new Map<string, string>();
  private zfsVersion: ZfsVersion = { major: 2, minor: 1, patch: 11, raw: "2.1.11-1" };
  private guidCounter = 1000;
  private readonly clock: () => number;

  constructor({ clock = () => Math.floor(Date.now() / 1000) }: { readonly clock?: () => number } = {}) {
    this.clock = clock;
  }

  setVersion(version: ZfsVersion): void {
    this.zfsVersion = version;
  }

  addPool({
    name,
    guid = String(++this.guidCounter),
    imported = false,
    heldElsewhere = false,
    devices = [],
    datasets = [],
  }: FakePoolSeed): string {
    const pool: FakePool = { name, guid, imported, heldElsewhere, devices, datasets: new Map() };
    this.pools.set(name, pool);
    for (const seed of [{ name: "" }, ...datasets]) this.addDataset(name, seed);
    return guid;
  }

  /** Adds a dataset to a seeded pool, mounted when the pool is imported and it mounts by itself. `""` is the root. */
  addDataset(poolName: string, seed: FakeDatasetSeed): void {
    const pool = this.pools.get(poolName);
    if (pool === undefined) throw new Error(`No seeded pool ${poolName}.`);
    const name = seed.name === "" ? poolName : `${poolName}/${seed.name}`;
    const type = seed.type ?? "filesystem";
    const dataset: FakeDataset =
      type === "volume"
        ? { type, mounted: false, mountpoint: null, canMount: null, encrypted: seed.encrypted ?? false }
        : {
            type,
            mounted: false,
            mountpoint: seed.mountpoint === undefined ? `/${name}` : seed.mountpoint,
            canMount: seed.canMount ?? "on",
            encrypted: seed.encrypted ?? false,
          };
    dataset.mounted = pool.imported && mountsOnImport(dataset);
    pool.datasets.set(name, dataset);
  }

  addSnapshot({ dataset, name, createdAtEpochSeconds, usedBytes = 0, label = null, holds = [] }: FakeSnapshotSeed): void {
    const now = this.clock();
    this.snapshots.push({
      dataset,
      name,
      createdAtEpochSeconds: createdAtEpochSeconds ?? now,
      usedBytes,
      label,
      holds: new Map(holds.map((tag) => [tag, new Date(now * 1000).toUTCString()])),
    });
  }

  addClone(origin: string, cloneName: string): void {
    this.clones.set(cloneName, origin);
  }

  async version(): Promise<ZfsVersion> {
    this.failures.check("version");
    return this.zfsVersion;
  }

  async listImportablePools(): Promise<ImportablePool[]> {
    this.failures.check("listImportablePools");
    return [...this.pools.values()]
      .filter((pool) => !pool.imported)
      .map(({ name, guid, heldElsewhere, devices }) => ({ name, guid, state: "ONLINE", heldElsewhere, devices }));
  }

  async listImportedPools(): Promise<ImportedPool[]> {
    this.failures.check("listImportedPools");
    return [...this.pools.values()]
      .filter((pool) => pool.imported)
      .map(({ name, guid, devices }) => ({
        name,
        guid,
        devices,
        sizeBytes: 1 << 30,
        allocatedBytes: 1 << 20,
        freeBytes: (1 << 30) - (1 << 20),
        health: "ONLINE",
      }));
  }

  async importPool(guid: string, { force = false }: { readonly force?: boolean } = {}): Promise<void> {
    this.failures.check("importPool");
    const pool = [...this.pools.values()].find((candidate) => candidate.guid === guid && !candidate.imported);
    if (!pool) throw failure("not-found", `cannot import '${guid}': no such pool available`);
    if (pool.heldElsewhere && !force) {
      throw new PoolInUseElsewhere(`cannot import '${pool.name}': pool was previously in use from another system.`);
    }
    pool.heldElsewhere = false;
    pool.imported = true;
    for (const dataset of pool.datasets.values()) dataset.mounted = mountsOnImport(dataset);
  }

  async exportPool(name: string): Promise<void> {
    this.failures.check("exportPool");
    const pool = this.requireImportedPool(name);
    for (const dataset of pool.datasets.values()) dataset.mounted = false;
    pool.imported = false;
  }

  async listDatasets(name: string): Promise<Dataset[]> {
    this.failures.check("listDatasets");
    const pool = this.requireImportedPool(name);
    return [...pool.datasets]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([datasetName, dataset]) => ({
        name: datasetName,
        type: dataset.type,
        mounted: dataset.mounted,
        mountpoint: dataset.mountpoint,
        canMount: dataset.canMount,
        encrypted: dataset.encrypted,
      }));
  }

  async mountDataset(name: string): Promise<void> {
    this.failures.check("mountDataset");
    const dataset = this.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (dataset.type === "volume") throw failure("unknown", `cannot mount '${name}': operation not applicable to datasets of this type`);
    if (dataset.canMount === "off") throw failure("unknown", `cannot mount '${name}': 'canmount' property is set to 'off'`);
    if (dataset.mounted) throw failure("unknown", `cannot mount '${name}': filesystem already mounted`);
    dataset.mounted = true;
  }

  async unmountDataset(name: string): Promise<void> {
    this.failures.check("unmountDataset");
    const dataset = this.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (!dataset.mounted) throw failure("unknown", `cannot unmount '${name}': not currently mounted`);
    dataset.mounted = false;
  }

  async listSnapshots(pool: string): Promise<Snapshot[]> {
    this.failures.check("listSnapshots");
    this.requireImportedPool(pool);
    return this.snapshotsOf(pool)
      .toSorted((a, b) => a.createdAtEpochSeconds - b.createdAtEpochSeconds)
      .map((snapshot) => ({
        fullName: fullName(snapshot),
        dataset: snapshot.dataset,
        name: snapshot.name,
        createdAtEpochSeconds: snapshot.createdAtEpochSeconds,
        usedBytes: snapshot.usedBytes,
        referencedBytes: snapshot.usedBytes,
        holdCount: snapshot.holds.size,
        label: snapshot.label,
      }));
  }

  /** Recursive below `dataset`, all or nothing, as `zfs snapshot -r` is. */
  async createSnapshot(dataset: string, name: string, { label }: { readonly label?: string } = {}): Promise<void> {
    this.failures.check("createSnapshot");
    if (this.findDataset(dataset) === undefined) throw failure("not-found", `cannot open '${dataset}': dataset does not exist`);
    const datasets = [...(this.pools.get(poolOf(dataset))?.datasets.keys() ?? [])].filter(
      (candidate) => candidate === dataset || candidate.startsWith(`${dataset}/`),
    );
    const existing = datasets.find((candidate) => this.findSnapshot(candidate, name) !== undefined);
    if (existing !== undefined) throw failure("exists", `cannot create snapshot '${existing}@${name}': dataset already exists`);
    for (const target of datasets) this.addSnapshot({ dataset: target, name, label: label || null });
  }

  /**
   * One `dataset@name` per target, never recursive. A dry run refuses a missing snapshot and a dependent clone, as
   * `zfs destroy -n` does; it passes a held one, since only the kernel checks holds, at the real destroy. Its total
   * is the `usedBytes` of the targets that passed, as their own results count them: the fake has no blocks shared
   * between snapshots.
   */
  async destroySnapshots(targets: readonly DatasetSnapshot[], { dryRun }: { readonly dryRun: boolean }): Promise<DestroySnapshotsOutcome> {
    this.failures.check("destroySnapshots");
    const results = targets.map((target) => this.destroyOne(target, dryRun));
    const passed = results.filter((result) => result.ok);
    const totalReclaimBytes = dryRun && passed.length > 0 ? passed.reduce((sum, { reclaimBytes }) => sum + reclaimBytes, 0) : null;
    return { results, totalReclaimBytes };
  }

  async hold(dataset: string, name: string): Promise<void> {
    this.failures.check("hold");
    const snapshot = this.findSnapshot(dataset, name);
    if (snapshot === undefined) throw failure("not-found", `cannot hold snapshot '${dataset}@${name}': dataset does not exist`);
    if (snapshot.holds.has(HOLD_TAG))
      throw failure("held", `cannot hold snapshot '${dataset}@${name}': tag already exists on this dataset`);
    snapshot.holds.set(HOLD_TAG, new Date(this.clock() * 1000).toUTCString());
  }

  async release(dataset: string, name: string): Promise<void> {
    this.failures.check("release");
    const snapshot = this.findSnapshot(dataset, name);
    if (snapshot === undefined) {
      throw failure("not-found", `cannot release hold from snapshot '${dataset}@${name}': dataset does not exist`);
    }
    if (!snapshot.holds.has(HOLD_TAG)) {
      throw failure("no-such-hold", `cannot release hold from snapshot '${dataset}@${name}': no such tag on this dataset`);
    }
    snapshot.holds.delete(HOLD_TAG);
  }

  async listHolds(dataset: string, name: string): Promise<SnapshotHold[]> {
    this.failures.check("listHolds");
    const snapshot = this.findSnapshot(dataset, name);
    if (snapshot === undefined) throw failure("not-found", `cannot open '${dataset}@${name}': dataset does not exist`);
    return [...snapshot.holds].map(([tag, createdAt]) => ({ snapshot: fullName(snapshot), tag, createdAt }));
  }

  private destroyOne({ dataset, name }: DatasetSnapshot, dryRun: boolean): DestroySnapshotResult {
    const target = this.findSnapshot(dataset, name);
    const fail = (reason: ZfsFailureReason, message: string): DestroySnapshotResult => ({
      dataset,
      name,
      ok: false,
      message,
      reason,
      candidates: [],
      reclaimBytes: 0,
    });
    if (target === undefined) return fail("not-found", "could not find any snapshots to destroy; check snapshot names.");
    const origin = fullName(target);
    const dependents = [...this.clones].filter(([, cloneOrigin]) => cloneOrigin === origin).map(([clone]) => clone);
    if (dependents.length > 0) {
      return fail(
        "dependent-clones",
        `cannot destroy '${origin}': snapshot has dependent clones\nuse '-R' to destroy the following datasets:\n${dependents.join("\n")}`,
      );
    }
    if (dryRun) return { dataset, name, ok: true, message: null, reason: null, candidates: [origin], reclaimBytes: target.usedBytes };
    if (target.holds.size > 0) return fail("busy", `cannot destroy snapshot ${origin}: dataset is busy`);
    this.snapshots.splice(this.snapshots.indexOf(target), 1);
    return { dataset, name, ok: true, message: null, reason: null, candidates: [], reclaimBytes: 0 };
  }

  private requireImportedPool(name: string): FakePool {
    const pool = this.pools.get(name);
    if (!pool?.imported) throw failure("not-found", `cannot open '${name}': no such pool`);
    return pool;
  }

  private findDataset(name: string): FakeDataset | undefined {
    const pool = this.pools.get(poolOf(name));
    return pool?.imported ? pool.datasets.get(name) : undefined;
  }

  private snapshotsOf(pool: string): FakeSnapshot[] {
    return this.snapshots.filter((snapshot) => poolOf(snapshot.dataset) === pool);
  }

  /** The snapshot `dataset@name` of an imported pool. */
  private findSnapshot(dataset: string, name: string): FakeSnapshot | undefined {
    if (!this.pools.get(poolOf(dataset))?.imported) return undefined;
    return this.snapshots.find((snapshot) => snapshot.dataset === dataset && snapshot.name === name);
  }
}
