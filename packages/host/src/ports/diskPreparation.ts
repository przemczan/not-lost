import type { DeviceRef } from "./fileSystem.ts";

/**
 * Reading, wiping and partitioning a whole Disk, whatever file system goes on it later (platform 0015). A disk is named
 * by its kernel name (`KERNEL_DISK_NAME`); any other name throws `InvalidBlockDevice` before anything is run.
 */

export interface Partition {
  readonly number: number;
  /** The partition's unique GUID, lower case, as `/dev/disk/by-partuuid/` names it. */
  readonly uuid: string;
  /** The GPT partition type, upper case, as `FileSystemPort.partitionType` gives it. */
  readonly typeGuid: string;
  readonly sizeBytes: number;
  /** The file system or member type found on it, such as `zfs_member`; `null` for none. */
  readonly fileSystem: string | null;
  /** The file system's label, such as a ZFS member's pool name; `null` for none. */
  readonly label: string | null;
}

export interface DiskSignature {
  /** The kernel name of the disk or partition holding it, such as `sdb` or `sdb1`. */
  readonly device: string;
  /** As `wipefs` names it, such as `gpt`, `PMBR` or `zfs_member`. */
  readonly type: string;
}

export interface DiskLayout {
  readonly sizeBytes: number;
  /** `null` for none, or a type other than GPT and MBR, which `signatures` still lists. */
  readonly tableType: "gpt" | "dos" | null;
  readonly partitions: readonly Partition[];
  /** Everything `wipefs` finds on the disk and on its partitions. */
  readonly signatures: readonly DiskSignature[];
}

export interface NewPartition {
  /** Whole MiB, or `"rest"` for the space left, on the last partition only. */
  readonly sizeBytes: number | "rest";
  /** The GPT partition type, such as `FileSystemPort.partitionType`. */
  readonly typeGuid: string;
}

export const MIB = 1024 * 1024;
export const MAX_NEW_PARTITIONS = 16;
const GUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

/** Why `partitions` cannot be written, or `null` when they can. Only the shape: whether they fit a disk is checked apart. */
export function newPartitionsProblem(partitions: readonly NewPartition[]): string | null {
  if (partitions.length === 0 || partitions.length > MAX_NEW_PARTITIONS) {
    return `A partition table takes 1 to ${MAX_NEW_PARTITIONS} partitions, not ${partitions.length}.`;
  }
  for (const [index, { sizeBytes, typeGuid }] of partitions.entries()) {
    if (!GUID.test(typeGuid)) return `Partition ${index + 1} has a type that is not a GUID: ${JSON.stringify(typeGuid)}.`;
    if (sizeBytes === "rest") {
      if (index !== partitions.length - 1) return `Only the last partition can take the rest of the disk, not partition ${index + 1}.`;
    } else if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes % MIB !== 0) {
      return `Partition ${index + 1} must be a whole number of MiB, not ${sizeBytes} bytes.`;
    }
  }
  return null;
}

/** Bytes the fixed sizes take, from the first aligned MiB, leaving the last MiB for the backup GPT. */
export function fixedPartitionBytes(partitions: readonly NewPartition[]): number {
  return partitions.reduce((sum, { sizeBytes }) => sum + (sizeBytes === "rest" ? 0 : sizeBytes), 0);
}

/** The space a GPT leaves for partitions: the first MiB (alignment and the primary table) and the last (backup table). */
export function usablePartitionBytes(diskSizeBytes: number): number {
  return Math.max(0, diskSizeBytes - 2 * MIB);
}

/** Whether a disk has nothing a new partition table would overwrite. */
export function isEmptyLayout(layout: DiskLayout): boolean {
  return layout.tableType === null && layout.partitions.length === 0 && layout.signatures.length === 0;
}

export interface DiskPreparationPort {
  /** Partitions and signatures of a whole disk, by kernel name (`sdb`). */
  readLayout(disk: string): Promise<DiskLayout>;
  /**
   * Removes every signature from each partition and the disk, then both GPT copies and the protective MBR. Throws
   * `DiskPreparationFailed` with `wipe-incomplete` when a partition or signature is left. It is not a secure erase.
   */
  wipe(disk: string): Promise<void>;
  /**
   * Writes a new GPT on a disk with none, each partition aligned to 1 MiB. Refuses a disk with a table, a partition
   * or a signature (`not-empty`), and partitions that are not 1 to 16 whole-MiB sizes with only the last `"rest"` or
   * do not fit (`invalid-partitions`), before writing anything. Answers each Partition's number and unique id.
   */
  writePartitionTable(disk: string, partitions: readonly NewPartition[]): Promise<Partition[]>;
  /**
   * The Whole disk's stable path, its `/dev/disk/by-id/usb-…` link, for a pool made on the whole disk. Throws
   * `DiskPreparationFailed` with `not-found` when no `usb-` link resolves to the disk, so a disk not behind USB never
   * gets one.
   */
  wholeDiskRef(disk: string): Promise<DeviceRef>;
}
