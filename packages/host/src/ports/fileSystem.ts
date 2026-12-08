import { InvalidBlockDevice, InvalidDatasetProperty, InvalidDatasetTarget, InvalidPoolName, InvalidZvolSize } from "../errors.ts";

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
  /** The Partition's number on its disk (`2` for `sdb2`, sysfs `partition`); null for a Whole disk. */
  readonly partitionNumber: number | null;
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
  /** The leaf devices present, each with its vdev GUID; a missing side of a mirror is in `absentMembers`. */
  readonly members: readonly PoolMember[];
  /** The vdev GUIDs of the leaves in the label's top-level mirror that have no device present, decimal text. */
  readonly absentMembers: readonly string[];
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
  /** The leaf devices present, each with its vdev GUID; a missing side of a mirror is in `absentMembers`. */
  readonly members: readonly PoolMember[];
  /** The vdev GUIDs of the leaves in the label's top-level mirror that have no device present, decimal text. */
  readonly absentMembers: readonly string[];
  /** The pool's `readonly` property: imported with `readonly=on`, so nothing can write to it (devices 0012). */
  readonly readOnly: boolean;
}

/** How a pool is imported: forced, or read-only; never both, as a read-only import is never forced (devices 0012). */
export type ImportPoolOptions = { readonly force: true } | { readonly readOnly: true };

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
  /**
   * The leaf's side of a `replacing` vdev while ZFS resilvers onto a new device: `"old"` for the side that leaves once
   * the resilver ends, `"new"` for the device taking its place; `null` outside one.
   */
  readonly replacing: "old" | "new" | null;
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
  /** `"off"` or an algorithm, as the host names it (`lz4`, `zstd`, and others read as they are, such as `gzip-9`). */
  readonly compression: string;
  /** `null` for none, and for a zvol. */
  readonly quotaBytes: number | null;
  readonly readOnly: boolean;
  /** A zvol's `volsize`; `null` for a filesystem. */
  readonly sizeBytes: number | null;
  /** A zvol whose `refreservation` is below its `volsize`, so it is thin (devices 0010); `null` for a filesystem. */
  readonly sparse: boolean | null;
}

/** Where a property's value comes from (platform 0015 › Properties). */
export type PropertySource = "local" | "inherited" | "default";

/** One property of a Dataset or Zvol, as `getProperties` reads it. */
export interface PropertyReading<Value> {
  readonly value: Value;
  readonly source: PropertySource;
  /** The full name of the dataset the value is inherited from; `null` unless `source` is `inherited`. */
  readonly inheritedFrom: string | null;
  /**
   * What the value would be if it were inherited: the parent's value (with the mountpoint followed down to this
   * dataset), or the file system's default on a pool's root dataset.
   */
  readonly valueIfInherited: Value;
}

/**
 * A Dataset's or a Zvol's neutral properties (platform 0015 › Properties). A Zvol answers only `compression` and
 * `readOnly`; the Dataset-only ones are absent.
 */
export interface DatasetProperties {
  /** `"off"` or an algorithm, as the host names it; a value outside `compressionAlgorithms()` is read as it is. */
  readonly compression: PropertyReading<string>;
  readonly readOnly: PropertyReading<boolean>;
  /** `null` for none. Datasets only. */
  readonly quotaBytes?: PropertyReading<number | null>;
  /** `null` for none. Datasets only. */
  readonly reservationBytes?: PropertyReading<number | null>;
  /** An absolute path, or `null` for `none` (and `legacy`, which is never set). Datasets only. */
  readonly mountpoint?: PropertyReading<string | null>;
  /** Datasets only. */
  readonly accessTime?: PropertyReading<boolean>;
}

/** `"inherit"` drops the dataset's own value (`zfs inherit`). */
export type PropertyChange<Value> = Value | "inherit";

/** The properties to change, each a new value or `"inherit"`; one left out stays as it is. */
export interface DatasetPropertyChanges {
  readonly compression?: PropertyChange<string>;
  readonly readOnly?: PropertyChange<boolean>;
  readonly quotaBytes?: PropertyChange<number | null>;
  readonly reservationBytes?: PropertyChange<number | null>;
  readonly mountpoint?: PropertyChange<string | null>;
  readonly accessTime?: PropertyChange<boolean>;
}

export type DatasetPropertyName = keyof DatasetPropertyChanges;

/** The properties a Zvol has; the others apply to filesystem Datasets only. */
export const ZVOL_PROPERTIES: readonly DatasetPropertyName[] = ["compression", "readOnly"];

export function propertyAppliesTo(property: DatasetPropertyName, type: DatasetType): boolean {
  return type === "filesystem" || ZVOL_PROPERTIES.includes(property);
}

/** One property of a `DatasetPropertyChanges` with its new value or `"inherit"`. */
export type PropertyChangeEntry = {
  readonly [Name in DatasetPropertyName]: readonly [Name, Exclude<DatasetPropertyChanges[Name], undefined>];
}[DatasetPropertyName];

/** The properties a `DatasetPropertyChanges` changes, in a fixed order. */
export function propertyChangeEntries(changes: DatasetPropertyChanges): PropertyChangeEntry[] {
  const { compression, readOnly, quotaBytes, reservationBytes, mountpoint, accessTime } = changes;
  const entries: PropertyChangeEntry[] = [];
  if (compression !== undefined) entries.push(["compression", compression]);
  if (readOnly !== undefined) entries.push(["readOnly", readOnly]);
  if (quotaBytes !== undefined) entries.push(["quotaBytes", quotaBytes]);
  if (reservationBytes !== undefined) entries.push(["reservationBytes", reservationBytes]);
  if (mountpoint !== undefined) entries.push(["mountpoint", mountpoint]);
  if (accessTime !== undefined) entries.push(["accessTime", accessTime]);
  return entries;
}

/** A compression value is one word (`lz4`, `gzip-9`), so it can never carry a second assignment or an option. */
const COMPRESSION_VALUE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Throws `InvalidDatasetProperty` for a value the port never sends, whatever the target: `legacy` or any mountpoint
 * that isn't an absolute path or `null`, a size that isn't a whole number of bytes, a compression that isn't one word.
 * Adapters call it before running anything.
 */
export function assertPropertyValues(dataset: string, changes: DatasetPropertyChanges): void {
  for (const [property, value] of propertyChangeEntries(changes)) {
    if (value === "inherit") continue;
    if (property === "mountpoint" && value === "legacy") throw new InvalidDatasetProperty(dataset, property, "is never set to legacy");
    if (property === "mountpoint" && value !== null && !value.startsWith("/")) {
      throw new InvalidDatasetProperty(dataset, property, "must be an absolute path or none");
    }
    if ((property === "quotaBytes" || property === "reservationBytes") && value !== null && !(Number.isSafeInteger(value) && value >= 0)) {
      throw new InvalidDatasetProperty(dataset, property, "must be a whole number of bytes");
    }
    if (property === "compression" && !COMPRESSION_VALUE.test(value)) {
      throw new InvalidDatasetProperty(dataset, property, "is not a compression algorithm's name");
    }
  }
}

/** Throws `InvalidDatasetProperty` for a property that doesn't apply to the target's type, such as a Zvol's quota. */
export function assertPropertiesApply(dataset: string, type: DatasetType, changes: DatasetPropertyChanges): void {
  for (const [property] of propertyChangeEntries(changes)) {
    if (!propertyAppliesTo(property, type)) throw new InvalidDatasetProperty(dataset, property, `doesn't apply to a ${type}`);
  }
}

/**
 * The mountpoint `dataset` inherits from `ancestor`'s, followed down by the names between them (`/tank/data` gives
 * `pool/data/child` `/tank/data/child`); none for none.
 */
export function inheritedMountpoint(ancestorMountpoint: string | null, ancestor: string, dataset: string): string | null {
  if (ancestorMountpoint === null) return null;
  const below = dataset.slice(ancestor.length + 1);
  return ancestorMountpoint.endsWith("/") ? `${ancestorMountpoint}${below}` : `${ancestorMountpoint}/${below}`;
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

export const MEBIBYTE = 1024 * 1024;

/** Throws `InvalidZvolSize` unless `sizeBytes` is a whole number of MiB, at least 1 MiB. Adapters call it first. */
export function assertZvolSize(name: string, sizeBytes: number): void {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < MEBIBYTE || sizeBytes % MEBIBYTE !== 0) {
    throw new InvalidZvolSize(name, sizeBytes);
  }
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
 * A leaf of a pool named by its vdev GUID, decimal text, as `zpool attach` and `zpool replace` take it (platform 0015):
 * a missing leaf has no device to name, and a kernel name changes when a disk is plugged in again.
 */
export type MemberRef = string;

const VDEV_GUID = /^[1-9][0-9]{0,19}$/;

/** Throws `InvalidBlockDevice` unless `member` is a vdev GUID. Adapters call it before running anything. */
export function assertMemberRef(member: string): void {
  if (!VDEV_GUID.test(member)) throw new InvalidBlockDevice(member, "a vdev GUID");
}

/**
 * A pool `createPool` makes (platform 0015). Prepare a disk makes Single pools only (devices 0006); a Mirror is made
 * later by attaching a second device.
 */
export interface NewPool {
  readonly name: string;
  readonly layout: "single";
  /** One stable path: a Partition's by-partuuid ref or the Whole disk's by-id ref. */
  readonly devices: readonly [DeviceRef];
}

/** ZFS's pool name syntax: a letter first, then letters, digits, `_`, `-`, `.` and `:`. */
const POOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]*$/;
/**
 * Names `zpool` keeps for vdev types (zpool-create(8): names beginning with `mirror`, `raidz`, `draid` or `spare`, and
 * the other vdev keywords as they are), and `c<digit>…`, which it reads as a device.
 */
const RESERVED_POOL_NAME = /^(mirror|raidz|draid|spare)|^(log|cache|special|dedup)$|^c\d/;
export const MAX_POOL_NAME_LENGTH = 128;

/** Why a pool can't be given this name, or `null` when it can. */
export function newPoolNameProblem(name: string): string | null {
  if (name.length === 0 || name.length > MAX_POOL_NAME_LENGTH) return `A pool name has 1 to ${MAX_POOL_NAME_LENGTH} characters.`;
  if (!POOL_NAME.test(name)) return "A pool name starts with a letter and has only letters, digits, _, -, . and :.";
  if (RESERVED_POOL_NAME.test(name)) return `ZFS keeps the name ${JSON.stringify(name)} for itself.`;
  return null;
}

/** Throws `InvalidPoolName` for a name `newPoolNameProblem` refuses. Adapters call it before running anything. */
export function assertPoolName(name: string): void {
  const problem = newPoolNameProblem(name);
  if (problem !== null) throw new InvalidPoolName(name, problem);
}

/** Any name ZFS lets a pool have, a space included, as one made elsewhere may: never an option, a dataset or a snapshot. */
const EXISTING_POOL_NAME = /^[A-Za-z][A-Za-z0-9_.: -]{0,254}$/;

/**
 * Throws `InvalidPoolName` unless `name` can be an existing pool's: looser than `assertPoolName`, as a pool made
 * elsewhere may have a name a new pool doesn't get. Adapters call it before running anything on a pool by name.
 */
export function assertExistingPoolName(name: string): void {
  if (!EXISTING_POOL_NAME.test(name)) throw new InvalidPoolName(name, "is not the name of a pool");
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

/**
 * The pool state a device's label holds (ZFS's `pool_state_t`): `active` (0), `exported` (1), `destroyed` (2), and
 * `other` for any other (a spare, a cache device, uninitialized, unavailable, potentially active).
 */
export type DeviceLabelState = "active" | "exported" | "destroyed" | "other";

/** What a device's label says of the pool it was last part of (platform 0017). */
export interface DeviceLabel {
  readonly poolName: string;
  readonly poolGuid: string;
  readonly state: DeviceLabelState;
  /** The leaf's own `whole_disk`: the pool was made on the whole disk. */
  readonly wholeDisk: boolean;
}

export interface FileSystemPort {
  /** Each pool's `layout` and `members` come from the ZFS label of each of its leaf devices (`zdb -l`), read-only. */
  listImportablePools(): Promise<ImportablePool[]>;
  /** As `listImportablePools`, `layout` and `members` from the labels. */
  listImportedPools(): Promise<ImportedPool[]>;
  /**
   * Never forced unless asked. Read-only imports with `readonly=on` and is never forced (devices 0012). Throws
   * `PoolInUseElsewhere` when another system holds the pool.
   */
  importPool(guid: string, options?: ImportPoolOptions): Promise<void>;
  exportPool(pool: string): Promise<void>;
  /**
   * Creates a Single pool on one device with `ashift=12`, `compression=lz4` and `atime=off`, never `-f`, so a device
   * with a label or in use makes it fail, and answers it as `listImportedPools` reads it back. Throws `InvalidPoolName`
   * and `InvalidBlockDevice` before running anything; `ZfsOperationFailed` (`exists`, `busy`) as ZFS answers.
   */
  createPool(pool: NewPool): Promise<ImportedPool>;
  /**
   * Destroys an imported pool, never `-f`, so a busy mount makes it fail. Throws `InvalidPoolName` before running
   * anything for a name no pool can have (`assertExistingPoolName`); the device keeps its ZFS label, as ZFS leaves it.
   */
  destroyPool(pool: string): Promise<void>;
  /**
   * Attaches `newDevice` to the imported pool's leaf `existingMember` (`zpool attach`), making a two-way mirror of a
   * Single pool, and answers the new leaf's vdev GUID as `poolStatus` reads it back. Never `-f`, so a device with a
   * label, in use or too small makes it fail. Throws `InvalidPoolName`, `InvalidBlockDevice` before running anything;
   * `ZfsOperationFailed` as ZFS answers.
   */
  attachMirrorDevice(pool: string, existingMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }>;
  /**
   * Replaces the imported pool's leaf `oldMember`, present or missing, with `newDevice` (`zpool replace`) and answers
   * the new leaf's vdev GUID as `poolStatus` reads it back. ZFS resilvers onto it, then detaches the old leaf. Never
   * `-f`. Throws as `attachMirrorDevice`.
   */
  replaceMirrorDevice(pool: string, oldMember: MemberRef, newDevice: DeviceRef): Promise<{ readonly vdevGuid: string }>;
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
   * Creates a filesystem dataset, with the given properties set on it and every other one inherited. The parent must
   * exist: never `-p`. `"inherit"` leaves a property inherited. Throws `ZfsOperationFailed` (`exists`, `not-found`) as
   * ZFS answers.
   */
  createDataset(name: string, properties?: DatasetPropertyChanges): Promise<void>;
  /** A Dataset's or a Zvol's properties, each with its source and the value it would take if inherited. */
  getProperties(name: string): Promise<DatasetProperties>;
  /**
   * Sets each value and drops each `"inherit"`. Throws `InvalidDatasetProperty` for a property that doesn't apply to
   * the target's type, before running anything. `legacy` is never sent: a mountpoint is a path or `null` (`none`).
   */
  setProperties(name: string, changes: DatasetPropertyChanges): Promise<void>;
  /** The compression algorithms offered besides `"off"`, in the order the UI lists them. */
  compressionAlgorithms(): readonly string[];
  /**
   * Renames a dataset inside its pool; its children and snapshots move with it. Never `-f`, `-r` or `-p`, so a busy
   * mount or a missing parent fails instead of being forced or made.
   */
  renameDataset(name: string, newName: string): Promise<void>;
  /**
   * Creates a zvol of `sizeBytes`, thin (`-s`) when `sparse`. The parent must exist: never `-p`, and never `-b`, so
   * ZFS picks the block size. Throws `InvalidZvolSize` for a size that isn't a positive whole MiB, before running
   * anything; `ZfsOperationFailed` (`exists`, `not-found`, out of space) as ZFS answers.
   */
  createZvol(name: string, sizeBytes: number, options: { readonly sparse: boolean }): Promise<void>;
  /**
   * Sets a zvol's `volsize`. Throws `InvalidZvolSize` for a size that isn't a positive whole MiB and
   * `InvalidDatasetTarget` for a target that isn't a zvol, before running anything.
   */
  resizeZvol(name: string, sizeBytes: number): Promise<void>;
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
  /**
   * Removes a destroyed pool's label from a device, never forced, so the file system itself refuses an active or
   * exported pool's label (platform 0017). Throws `InvalidBlockDevice` for anything but a `DeviceRef`, before anything
   * is run, and `ZfsOperationFailed` when the host refuses.
   */
  clearDestroyedPoolLabels(device: DeviceRef): Promise<void>;
  /**
   * The file system's own label on a device, read-only (`zdb -l`), or `null` when it has none that names a pool.
   * Throws `InvalidBlockDevice` for anything but a `DeviceRef`, before anything is run.
   */
  readDeviceLabel(device: DeviceRef): Promise<DeviceLabel | null>;
  /** The GPT partition type a Partition made for this file system gets. */
  readonly partitionType: string;
}
