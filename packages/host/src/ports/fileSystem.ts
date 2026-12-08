import { InvalidBlockDevice, InvalidDatasetTarget } from "../errors.ts";

/**
 * The file-system-neutral port for Pools, Datasets and mounting (platform 0015). ZFS is its only implementation.
 * What only ZFS has (snapshots, holds, `zfs version`) stays on `ZfsPort`.
 */

/**
 * A pool's shape (devices 0006), read from its ZFS labels: `single`, one leaf device; `mirror`, a two-way mirror of
 * two leaf devices on two different disks; `other`, anything else (raidz, a stripe, a wider mirror, both sides on one
 * disk, log, cache or spare devices), which NotLost never touches. A pool whose labels can't be read is `other`.
 */
export type PoolLayout = "single" | "mirror" | "other";

/** One leaf device of a pool on a disk, read from its ZFS label (`zdb -l`), read-only. File-backed leaves have none. */
export interface PoolMember {
  /** The leaf vdev's GUID (`guid` in its label), decimal text. */
  readonly vdevGuid: string;
  /** The kernel name of the disk holding it, such as `sdb`. */
  readonly disk: string;
  /** The GPT unique id (`PARTUUID`, lower case) of the Partition it is on; null for a Whole disk. */
  readonly partitionUuid: string | null;
  /** The label's `whole_disk`: ZFS made the pool on the whole disk and partitioned it itself. */
  readonly wholeDisk: boolean;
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
  readonly layout: PoolLayout;
  /** The leaf devices present, each with its vdev GUID; a missing side of a mirror is not listed. */
  readonly members: readonly PoolMember[];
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
  readonly layout: PoolLayout;
  /** The leaf devices present, each with its vdev GUID; a missing side of a mirror is not listed. */
  readonly members: readonly PoolMember[];
}

/** A pool's or a member's state, in ZFS's words (platform 0015): the states the UI needs to tell apart. */
export type PoolHealthState = "online" | "degraded" | "faulted" | "offline" | "unavailable" | "removed" | "suspended";

/** One leaf device of an imported pool, as `zpool status` shows it. */
export interface PoolStatusMember {
  /** The leaf vdev's GUID, decimal text, as `zpool status -g` prints it. */
  readonly vdevGuid: string;
  /**
   * The kernel name of the disk holding the leaf, such as `sdb`, or the file's path for a file-backed leaf; `null`
   * when the leaf is missing.
   */
  readonly device: string | null;
  readonly state: PoolHealthState;
  readonly readErrors: number;
  readonly writeErrors: number;
  readonly checksumErrors: number;
}

export type PoolScanKind = "scrub" | "resilver";

export type PoolScanState = "running" | "finished" | "canceled";

/** The last or running scrub or resilver of a pool. */
export interface PoolScan {
  readonly kind: PoolScanKind;
  readonly state: PoolScanState;
  /** From 0 to 1; 1 once finished. */
  readonly progress: number;
  /** ISO 8601. */
  readonly startedAt: string;
  /** ISO 8601; `null` while running. */
  readonly finishedAt: string | null;
  readonly bytesRepaired: number;
  readonly errors: number;
}

/** An imported pool's status (platform 0015). */
export interface PoolStatus {
  readonly state: PoolHealthState;
  readonly members: readonly PoolStatusMember[];
  /** `null` when the pool was never scrubbed or resilvered. */
  readonly scan: PoolScan | null;
  /** The count of damaged files. */
  readonly dataErrors: number;
  /** The host's own explanation (`status:` and `action:`), or `null` when it gives none. */
  readonly message: string | null;
}

export type CanMount = "on" | "off" | "noauto";

export type DatasetType = "filesystem" | "zvol";

export interface Dataset {
  readonly name: string;
  /** Zvols are listed so their snapshots can be chosen by dataset; they are never mounted (snapshots 0005). */
  readonly type: DatasetType;
  readonly mounted: boolean;
  /** `null` for `none`, `legacy` and `-`, and for a zvol. */
  readonly mountpoint: string | null;
  /** `null` for a zvol. */
  readonly canMount: CanMount | null;
  /** `encryption` is anything but `off`. */
  readonly encrypted: boolean;
  /** `used`: the dataset, its children and their snapshots. */
  readonly usedBytes: number;
  /** `available`: what it may still write, after quotas and the pool's free space. */
  readonly availableBytes: number;
}

export type DestroyCandidateType = "filesystem" | "zvol" | "snapshot";

/** One thing a destroy takes with it, by its full name (`pool/a/b` or `pool/a@snap`). */
export interface DestroyCandidate {
  readonly name: string;
  readonly type: DestroyCandidateType;
}

/** What `FileSystemPort.destroy` answers (platform 0015). */
export interface DestroyOutcome {
  /** Everything that goes, the target itself included; a dry run fills it from the host's own plan. */
  readonly candidates: readonly DestroyCandidate[];
  readonly reclaimBytes: number;
  readonly ok: boolean;
  /** The host's message when it failed; `null` otherwise. */
  readonly message: string | null;
}

/**
 * A stable path of a block device, built by the helper: `/dev/disk/by-partuuid/<uuid>` for a Partition,
 * `/dev/disk/by-id/<name>` for a Whole disk. Never a kernel name such as `/dev/sdb`, which changes when a disk is
 * plugged in again.
 */
export type DeviceRef = string;

const PARTUUID_REF = /^\/dev\/disk\/by-partuuid\/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const BY_ID_PREFIX = "/dev/disk/by-id/";

export function isDeviceRef(device: string): boolean {
  if (PARTUUID_REF.test(device)) return true;
  if (!device.startsWith(BY_ID_PREFIX)) return false;
  const name = device.slice(BY_ID_PREFIX.length);
  // `.` and anything with `..` or `/` would leave the by-id directory.
  return name !== "" && name !== "." && !name.includes("/") && !name.includes("..");
}

/** Throws `InvalidBlockDevice` unless `device` is a `DeviceRef`. Adapters call it before running anything. */
export function assertDeviceRef(device: string): void {
  if (!isDeviceRef(device)) throw new InvalidBlockDevice(device, "a /dev/disk/by-partuuid/ or /dev/disk/by-id/ path");
}

/**
 * Throws `InvalidDatasetTarget` unless `name` is a dataset or zvol below a pool's root: `pool/a`, never `pool` (that
 * is the pool's destroy), a snapshot (`@`), a bookmark (`#`), an empty part or a leading `-`. Adapters call it before
 * running anything.
 */
export function assertDestroyTarget(name: string): void {
  if (name.startsWith("-") || name.includes("@") || name.includes("#") || name.split("/").includes("")) {
    throw new InvalidDatasetTarget(name, "is not a dataset or zvol name");
  }
  if (!name.includes("/")) throw new InvalidDatasetTarget(name, "is a pool's root dataset, which only the pool's destroy removes");
}

export interface FileSystemPort {
  /** Each pool's `layout` and `members` come from the ZFS label of each of its leaf devices (`zdb -l`), read-only. */
  listImportablePools(): Promise<ImportablePool[]>;
  /** As `listImportablePools`, `layout` and `members` from the labels. */
  listImportedPools(): Promise<ImportedPool[]>;
  /** Never forced unless asked. Throws `PoolInUseElsewhere` when another system holds the pool. */
  importPool(guid: string, options?: { readonly force?: boolean }): Promise<void>;
  exportPool(pool: string): Promise<void>;
  /** An imported pool's status, its members with their vdev GUIDs. Throws when the pool isn't imported. */
  poolStatus(pool: string): Promise<PoolStatus>;
  /** Starts a scrub; one already running counts as started. Throws while the pool is resilvering. */
  startScrub(pool: string): Promise<void>;
  /** Stops the running scrub; none running counts as stopped. Throws while the pool is resilvering. */
  stopScrub(pool: string): Promise<void>;
  listDatasets(pool: string): Promise<Dataset[]>;
  mountDataset(name: string): Promise<void>;
  unmountDataset(name: string): Promise<void>;
  /**
   * Creates a filesystem dataset whose properties are all inherited. The parent must exist: never `-p`. Throws
   * `ZfsOperationFailed` (`exists`, `not-found`) as ZFS answers.
   */
  createDataset(name: string): Promise<void>;
  /**
   * Renames a dataset inside its pool; its children and snapshots move with it. Never `-f`, `-r` or `-p`, so a busy
   * mount or a missing parent fails instead of being forced or made.
   */
  renameDataset(name: string, newName: string): Promise<void>;
  /**
   * Destroys a dataset or zvol and everything below it (`-r`), never `-R` or `-f`, so a dependent clone elsewhere or
   * a busy mount makes it fail. A dry run answers what would go and changes nothing. Throws `InvalidDatasetTarget`
   * for a pool's root dataset before running anything. A host refusal answers `ok: false` with its message.
   */
  destroy(name: string, options: { readonly dryRun: boolean }): Promise<DestroyOutcome>;
  /**
   * Removes the file system's own labels from a device before a Disk is wiped, which a generic wipe can miss. Throws
   * `InvalidBlockDevice` for anything but a `DeviceRef`, before anything is run.
   */
  clearLabels(device: DeviceRef): Promise<void>;
  /** The GPT partition type a Partition made for this file system gets. */
  readonly partitionType: string;
}
