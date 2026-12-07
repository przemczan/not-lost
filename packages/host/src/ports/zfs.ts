import type { ZfsFailureReason } from "../errors.ts";

export interface ZfsVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  /** The version text as printed, such as `2.1.11-1`. */
  readonly raw: string;
}

/** OpenZFS 2.1 or later is required (snapshots 0004). */
export function isSupportedZfsVersion(version: ZfsVersion): boolean {
  return version.major > 2 || (version.major === 2 && version.minor >= 1);
}

export interface ImportablePool {
  readonly name: string;
  /** Decimal text: a GUID does not fit a JavaScript number. */
  readonly guid: string;
  readonly state: string;
  /** Another system holds the pool: importing needs force. */
  readonly heldElsewhere: boolean;
  /** Kernel names of the disks holding the pool's leaf vdevs, such as `sdb`. Empty for file-backed vdevs. */
  readonly devices: readonly string[];
}

export interface ImportedPool {
  readonly name: string;
  readonly guid: string;
  readonly sizeBytes: number;
  readonly allocatedBytes: number;
  readonly freeBytes: number;
  readonly health: string;
  /** Kernel names of the disks holding the pool's leaf vdevs, such as `sdb`. Empty for file-backed vdevs. */
  readonly devices: readonly string[];
}

export type CanMount = "on" | "off" | "noauto";

export type DatasetType = "filesystem" | "volume";

export interface Dataset {
  readonly name: string;
  /** Volumes are listed so their snapshots can be chosen by dataset; they are never mounted (snapshots 0005). */
  readonly type: DatasetType;
  readonly mounted: boolean;
  /** `null` for `none`, `legacy` and `-`, and for a volume. */
  readonly mountpoint: string | null;
  /** `null` for a volume. */
  readonly canMount: CanMount | null;
  /** `encryption` is anything but `off`. */
  readonly encrypted: boolean;
}

export interface Snapshot {
  /** `pool/dataset@name` */
  readonly fullName: string;
  readonly dataset: string;
  /** The part after `@`. */
  readonly name: string;
  readonly createdAtEpochSeconds: number;
  readonly usedBytes: number;
  readonly referencedBytes: number;
  /** `userrefs`: more than 0 means a hold exists. */
  readonly holdCount: number;
  /** The `notlost:label` property. */
  readonly label: string | null;
}

export interface SnapshotHold {
  readonly snapshot: string;
  readonly tag: string;
  /** As ZFS prints it. */
  readonly createdAt: string;
}

/** One `dataset@name`. */
export interface DatasetSnapshot {
  /** The full ZFS name of the dataset. */
  readonly dataset: string;
  /** The part after `@`. */
  readonly name: string;
}

export interface DestroySnapshotResult {
  /** The target asked for. */
  readonly dataset: string;
  readonly name: string;
  /** For a dry run: it would be destroyed. */
  readonly ok: boolean;
  /** ZFS's own message when `ok` is false. */
  readonly message: string | null;
  readonly reason: ZfsFailureReason | null;
  /** Dry run only: every `dataset@name` that would go; without `-r`, the target alone. */
  readonly candidates: readonly string[];
  /** Dry run only: bytes the destroy would free. */
  readonly reclaimBytes: number;
}

/**
 * What `destroySnapshots` answers, the same shape for both modes (helper-spec): a result per target, and for a dry
 * run the space the targets that passed would free together, summed over one combined `zfs destroy -nvp
 * <dataset>@<a>,<b>,…` per dataset, which counts blocks adjacent snapshots share. Null for a real destroy, and for a
 * dry run where no target passed.
 */
export interface DestroySnapshotsOutcome {
  readonly results: readonly DestroySnapshotResult[];
  readonly totalReclaimBytes: number | null;
}

export const HOLD_TAG = "notlost";

export interface ZfsPort {
  version(): Promise<ZfsVersion>;
  listImportablePools(): Promise<ImportablePool[]>;
  listImportedPools(): Promise<ImportedPool[]>;
  /** Never forced unless asked. Throws `PoolInUseElsewhere` when another system holds the pool. */
  importPool(guid: string, options?: { readonly force?: boolean }): Promise<void>;
  exportPool(pool: string): Promise<void>;
  listDatasets(pool: string): Promise<Dataset[]>;
  mountDataset(name: string): Promise<void>;
  unmountDataset(name: string): Promise<void>;
  listSnapshots(pool: string): Promise<Snapshot[]>;
  /** Recursive below `dataset`: one same-named snapshot on it and every dataset below it, in one atomic command. */
  createSnapshot(dataset: string, name: string, options?: { readonly label?: string }): Promise<void>;
  /**
   * One result per target, one `zfs destroy <dataset>@<name>` each, never `-r` or `-R`; each failure keeps its own
   * message. The targets are all on one pool.
   */
  destroySnapshots(targets: readonly DatasetSnapshot[], options: { readonly dryRun: boolean }): Promise<DestroySnapshotsOutcome>;
  /** Holds `dataset@name` alone with tag `notlost`, never `-r`. */
  hold(dataset: string, name: string): Promise<void>;
  /** Releases tag `notlost` from `dataset@name` alone, never `-r`. */
  release(dataset: string, name: string): Promise<void>;
  /** Holds of every tag on `dataset@name`, so a hold made by someone else shows. */
  listHolds(dataset: string, name: string): Promise<SnapshotHold[]>;
}
