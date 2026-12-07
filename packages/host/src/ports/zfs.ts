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

export interface Dataset {
  readonly name: string;
  readonly mounted: boolean;
  /** `null` for `none`, `legacy` and `-`. */
  readonly mountpoint: string | null;
  readonly canMount: CanMount;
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

export interface DestroySnapshotResult {
  /** The snapshot name asked for. */
  readonly name: string;
  /** For a dry run: it would be destroyed. */
  readonly ok: boolean;
  /** ZFS's own message when `ok` is false. */
  readonly message: string | null;
  readonly reason: ZfsFailureReason | null;
  /** Dry run only: every `pool/dataset@name` that would go, children included. */
  readonly candidates: readonly string[];
  /** Dry run only: bytes the destroy would free. */
  readonly reclaimBytes: number;
}

/**
 * What `destroySnapshots` answers, the same shape for both modes (helper-spec): a result per name, and for a dry
 * run the space the names that passed would free together, from one combined `zfs destroy -nvp -r`, which counts
 * blocks adjacent snapshots share. Null for a real destroy, and for a dry run where no name passed.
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
  /** Recursive: one same-named snapshot on every dataset of the pool. */
  createSnapshot(pool: string, name: string, options?: { readonly label?: string }): Promise<void>;
  /** One result per name, never `-R`; a real destroy is one command per name, so each failure keeps its own message. */
  destroySnapshots(pool: string, names: readonly string[], options: { readonly dryRun: boolean }): Promise<DestroySnapshotsOutcome>;
  /** Recursive hold with tag `notlost`. */
  hold(pool: string, name: string): Promise<void>;
  release(pool: string, name: string): Promise<void>;
  /** Holds of every tag, so a hold made by someone else shows. */
  listHolds(pool: string, name: string): Promise<SnapshotHold[]>;
}
