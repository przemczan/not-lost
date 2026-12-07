import { PoolInUseElsewhere, ZfsOperationFailed, type ZfsFailureReason } from "../errors.ts";
import {
  HOLD_TAG,
  type CanMount,
  type Dataset,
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
  /** Relative to the pool: `data` is `pool/data`. */
  readonly name: string;
  readonly canMount?: CanMount;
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
  readonly datasets?: readonly FakeDatasetSeed[];
}

export interface FakeSnapshotSeed {
  /** Full dataset name, such as `pool/data`. */
  readonly dataset: string;
  readonly name: string;
  readonly createdAtEpochSeconds?: number;
  readonly usedBytes?: number;
  readonly label?: string | null;
  /** Hold tags, such as `notlost` or one someone else made. */
  readonly holds?: readonly string[];
}

interface FakeDataset {
  mounted: boolean;
  readonly mountpoint: string;
  readonly canMount: CanMount;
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
const fullName = (snapshot: FakeSnapshot) => `${snapshot.dataset}@${snapshot.name}`;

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
    for (const seed of [{ name: "" }, ...datasets] as FakeDatasetSeed[]) {
      const dataset = seed.name === "" ? name : `${name}/${seed.name}`;
      pool.datasets.set(dataset, {
        mounted: imported && (seed.canMount ?? "on") === "on",
        mountpoint: `/${dataset}`,
        canMount: seed.canMount ?? "on",
        encrypted: seed.encrypted ?? false,
      });
    }
    this.pools.set(name, pool);
    return guid;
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
    for (const dataset of pool.datasets.values()) dataset.mounted = dataset.canMount === "on";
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

  async createSnapshot(pool: string, name: string, { label }: { readonly label?: string } = {}): Promise<void> {
    this.failures.check("createSnapshot");
    const found = this.requireImportedPool(pool);
    if (this.snapshotsOf(pool).some((snapshot) => snapshot.name === name)) {
      throw failure("exists", `cannot create snapshot '${pool}@${name}': dataset already exists`);
    }
    for (const dataset of found.datasets.keys()) this.addSnapshot({ dataset, name, label: label || null });
  }

  /**
   * A dry run refuses a missing snapshot and a dependent clone, as `zfs destroy -n` does; it passes a held one, since
   * only the kernel checks holds, at the real destroy. Its total is the `usedBytes` of the names that passed, as their
   * own results count them: the fake has no blocks shared between snapshots.
   */
  async destroySnapshots(
    pool: string,
    names: readonly string[],
    { dryRun }: { readonly dryRun: boolean },
  ): Promise<DestroySnapshotsOutcome> {
    this.failures.check("destroySnapshots");
    const results = names.map((name) => this.destroyOne(pool, name, dryRun));
    const passed = results.filter((result) => result.ok);
    const totalReclaimBytes = dryRun && passed.length > 0 ? passed.reduce((sum, { reclaimBytes }) => sum + reclaimBytes, 0) : null;
    return { results, totalReclaimBytes };
  }

  async hold(pool: string, name: string): Promise<void> {
    this.failures.check("hold");
    const targets = this.snapshotsNamed(pool, name);
    if (targets.length === 0) throw failure("not-found", `cannot hold snapshot '${pool}@${name}': dataset does not exist`);
    if (targets.some((snapshot) => snapshot.holds.has(HOLD_TAG))) {
      throw failure("held", `cannot hold snapshot '${pool}@${name}': tag already exists on this dataset`);
    }
    for (const snapshot of targets) snapshot.holds.set(HOLD_TAG, new Date(this.clock() * 1000).toUTCString());
  }

  async release(pool: string, name: string): Promise<void> {
    this.failures.check("release");
    const targets = this.snapshotsNamed(pool, name);
    if (targets.length === 0) throw failure("not-found", `cannot release hold from snapshot '${pool}@${name}': dataset does not exist`);
    if (!targets.some((snapshot) => snapshot.holds.has(HOLD_TAG))) {
      throw failure("no-such-hold", `cannot release hold from snapshot '${pool}@${name}': no such tag on this dataset`);
    }
    for (const snapshot of targets) snapshot.holds.delete(HOLD_TAG);
  }

  async listHolds(pool: string, name: string): Promise<SnapshotHold[]> {
    this.failures.check("listHolds");
    const targets = this.snapshotsNamed(pool, name);
    if (targets.length === 0) throw failure("not-found", `cannot open '${pool}@${name}': dataset does not exist`);
    return targets.flatMap((snapshot) => [...snapshot.holds].map(([tag, createdAt]) => ({ snapshot: fullName(snapshot), tag, createdAt })));
  }

  private destroyOne(pool: string, name: string, dryRun: boolean): DestroySnapshotResult {
    const targets = this.snapshotsNamed(pool, name);
    const fail = (reason: ZfsFailureReason, message: string): DestroySnapshotResult => ({
      name,
      ok: false,
      message,
      reason,
      candidates: [],
      reclaimBytes: 0,
    });
    if (targets.length === 0) return fail("not-found", "could not find any snapshots to destroy; check snapshot names.");
    const candidates = targets.map(fullName);
    const dependents = [...this.clones].filter(([, origin]) => candidates.includes(origin));
    const cloned = dependents[0];
    if (cloned) {
      const names = dependents.map(([clone]) => clone).join("\n");
      return fail(
        "dependent-clones",
        `cannot destroy '${cloned[1]}': snapshot has dependent clones\nuse '-R' to destroy the following datasets:\n${names}`,
      );
    }
    if (dryRun) {
      return {
        name,
        ok: true,
        message: null,
        reason: null,
        candidates,
        reclaimBytes: targets.reduce((sum, { usedBytes }) => sum + usedBytes, 0),
      };
    }
    const held = targets.find((snapshot) => snapshot.holds.size > 0);
    if (held) return fail("busy", `cannot destroy snapshot ${fullName(held)}: dataset is busy`);
    for (const target of targets) this.snapshots.splice(this.snapshots.indexOf(target), 1);
    return { name, ok: true, message: null, reason: null, candidates: [], reclaimBytes: 0 };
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

  private snapshotsNamed(pool: string, name: string): FakeSnapshot[] {
    return this.snapshotsOf(pool).filter((snapshot) => snapshot.name === name);
  }
}
