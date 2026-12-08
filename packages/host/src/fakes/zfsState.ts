import { ZfsOperationFailed, type ZfsFailureReason } from "../errors.ts";
import type { CanMount, DatasetType, PoolLayout, PoolMember, PoolScan } from "../ports/fileSystem.ts";
import type { ZfsVersion } from "../ports/zfs.ts";

export interface FakeDatasetSeed {
  /** Relative to the pool: `data` is `pool/data`, `data/child` is `pool/data/child`. */
  readonly name: string;
  /** Default `filesystem`. A zvol is never mounted and has no mountpoint or canmount. */
  readonly type?: DatasetType;
  /** A filesystem's; default `on`. Ignored for a zvol. */
  readonly canMount?: CanMount;
  /** A filesystem's; default `/<full name>`, null for `none` or `legacy`. Ignored for a zvol. */
  readonly mountpoint?: string | null;
  readonly encrypted?: boolean;
  /** The bytes its own data takes, without its children and snapshots; default 0. */
  readonly usedBytes?: number;
}

export interface FakePoolSeed {
  readonly name: string;
  readonly guid?: string;
  /** Imported pools have their datasets mounted. Default: not imported. */
  readonly imported?: boolean;
  readonly heldElsewhere?: boolean;
  /** Kernel names of the disks under the pool, such as `sdb`. Default: the disks of `members`, else none. */
  readonly devices?: readonly string[];
  /**
   * Its leaf devices, as read from their labels. Default: one Whole disk member per device, each with a new vdev GUID.
   */
  readonly members?: readonly PoolMember[];
  /** Default: `single` for one member or none, `mirror` for two on two different disks, `other` otherwise. */
  readonly layout?: PoolLayout;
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

export interface FakeDataset {
  readonly type: DatasetType;
  mounted: boolean;
  mountpoint: string | null;
  /** Whether `mountpoint` is inherited, so a rename moves it with the dataset's new name. */
  readonly mountpointInherited: boolean;
  readonly canMount: CanMount | null;
  readonly encrypted: boolean;
  /** Its own data, without its children and snapshots. */
  readonly usedBytes: number;
}

/** Every imported fake pool's size and space, as `listImportedPools` answers them; `available` is the free space. */
export const FAKE_POOL_SIZE_BYTES = 1 << 30;
export const FAKE_POOL_ALLOCATED_BYTES = 1 << 20;
export const FAKE_POOL_FREE_BYTES = FAKE_POOL_SIZE_BYTES - FAKE_POOL_ALLOCATED_BYTES;

export interface FakePool {
  readonly name: string;
  readonly guid: string;
  imported: boolean;
  heldElsewhere: boolean;
  readonly devices: readonly string[];
  readonly layout: PoolLayout;
  readonly members: readonly PoolMember[];
  readonly datasets: Map<string, FakeDataset>;
  /** The last or running scrub or resilver; null when there was none. */
  scan: PoolScan | null;
}

export interface FakeSnapshot {
  readonly dataset: string;
  readonly name: string;
  readonly createdAtEpochSeconds: number;
  readonly usedBytes: number;
  readonly label: string | null;
  readonly holds: Map<string, string>;
}

export const poolOf = (dataset: string) => dataset.split("/", 1)[0] ?? dataset;
/** `pool/a/b` is `pool/a`'s; a pool's root has no parent. */
export const parentOf = (dataset: string): string | null => (dataset.includes("/") ? dataset.slice(0, dataset.lastIndexOf("/")) : null);
/** Whether `dataset` is `root` or below it. */
export const isInTree = (dataset: string, root: string) => dataset === root || dataset.startsWith(`${root}/`);
/** The mountpoint a dataset inherits from its parent's: the parent's with its own last name added; none for none. */
export function inheritedMountpoint(parentMountpoint: string | null, dataset: string): string | null {
  if (parentMountpoint === null) return null;
  const leaf = dataset.slice(dataset.lastIndexOf("/") + 1);
  return parentMountpoint.endsWith("/") ? `${parentMountpoint}${leaf}` : `${parentMountpoint}/${leaf}`;
}
/** ZFS's own refusal of a name that is not a dataset's, such as a snapshot's or one with an empty part. */
export function invalidDatasetName(name: string): string | null {
  if (name.includes("@")) return "snapshot delimiter '@' is not expected here";
  if (name.includes("#")) return "bookmark delimiter '#' is not expected here";
  if (name.startsWith("-") || name.split("/").includes("")) return "invalid character in name";
  return null;
}
export const fullName = (snapshot: { readonly dataset: string; readonly name: string }) => `${snapshot.dataset}@${snapshot.name}`;
/** Whether a filesystem mounts by itself on import. */
export const mountsOnImport = (dataset: FakeDataset) =>
  dataset.type === "filesystem" && dataset.canMount === "on" && dataset.mountpoint !== null;

export function failure(reason: ZfsFailureReason, message: string): ZfsOperationFailed {
  return new ZfsOperationFailed(reason, message);
}

/**
 * The in-memory ZFS host behind `FakeZfsHost`'s two views, so a pool exported through one is gone from the other.
 * Messages copy OpenZFS's own so `reason` classification matches the real adapters.
 */
export class FakeZfsState {
  readonly pools = new Map<string, FakePool>();
  readonly snapshots: FakeSnapshot[] = [];
  /** Clone dataset name to the `dataset@snapshot` it came from. */
  readonly clones = new Map<string, string>();
  zfsVersion: ZfsVersion = { major: 2, minor: 1, patch: 11, raw: "2.1.11-1" };
  readonly clock: () => number;
  private guidCounter = 1000;

  constructor(clock: () => number) {
    this.clock = clock;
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

  /** The clock's time, ISO 8601. */
  now(): string {
    return new Date(this.clock() * 1000).toISOString();
  }

  nextGuid(): string {
    return String(++this.guidCounter);
  }

  requireImportedPool(name: string): FakePool {
    const pool = this.pools.get(name);
    if (!pool?.imported) throw failure("not-found", `cannot open '${name}': no such pool`);
    return pool;
  }

  findDataset(name: string): FakeDataset | undefined {
    const pool = this.pools.get(poolOf(name));
    return pool?.imported ? pool.datasets.get(name) : undefined;
  }

  snapshotsOf(pool: string): FakeSnapshot[] {
    return this.snapshots.filter((snapshot) => poolOf(snapshot.dataset) === pool);
  }

  /** The snapshot `dataset@name` of an imported pool. */
  findSnapshot(dataset: string, name: string): FakeSnapshot | undefined {
    if (!this.pools.get(poolOf(dataset))?.imported) return undefined;
    return this.snapshots.find((snapshot) => snapshot.dataset === dataset && snapshot.name === name);
  }
}
