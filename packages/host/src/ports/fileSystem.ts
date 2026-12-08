import { InvalidBlockDevice } from "../errors.ts";

/**
 * The file-system-neutral port for Pools, Datasets and mounting (platform 0015). ZFS is its only implementation.
 * What only ZFS has (snapshots, holds, `zfs version`) stays on `ZfsPort`.
 */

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

export interface FileSystemPort {
  listImportablePools(): Promise<ImportablePool[]>;
  listImportedPools(): Promise<ImportedPool[]>;
  /** Never forced unless asked. Throws `PoolInUseElsewhere` when another system holds the pool. */
  importPool(guid: string, options?: { readonly force?: boolean }): Promise<void>;
  exportPool(pool: string): Promise<void>;
  listDatasets(pool: string): Promise<Dataset[]>;
  mountDataset(name: string): Promise<void>;
  unmountDataset(name: string): Promise<void>;
  /**
   * Removes the file system's own labels from a device before a Disk is wiped, which a generic wipe can miss. Throws
   * `InvalidBlockDevice` for anything but a `DeviceRef`, before anything is run.
   */
  clearLabels(device: DeviceRef): Promise<void>;
  /** The GPT partition type a Partition made for this file system gets. */
  readonly partitionType: string;
}
