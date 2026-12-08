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
  /** Where it starts on the disk, in bytes (`lsblk` `START`, which counts 512-byte sectors whatever the disk's own). */
  readonly startBytes: number;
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

/** A gap of a GPT a new Partition can take (platform 0017): both ends on whole MiB, the first and last MiB never. */
export interface FreeSpace {
  readonly startBytes: number;
  readonly sizeBytes: number;
}

export interface DiskLayout {
  readonly sizeBytes: number;
  /** The disk's logical sector size (`lsblk` `LOG-SEC`), the unit `sgdisk` counts sectors in. */
  readonly logicalSectorBytes: number;
  /** `null` for none, or a type other than GPT and MBR, which `signatures` still lists. */
  readonly tableType: "gpt" | "dos" | null;
  readonly partitions: readonly Partition[];
  /** The gaps of a GPT of at least `MIN_POOL_PARTITION_BYTES`, by start (`freeSpacesOf`); empty for any other table. */
  readonly freeSpaces: readonly FreeSpace[];
  /** Everything `wipefs` finds on the disk and on its partitions. */
  readonly signatures: readonly DiskSignature[];
}

export interface NewPartition {
  /** Whole MiB, or `"rest"` for the space left, on the last partition only. */
  readonly sizeBytes: number | "rest";
  /** The GPT partition type, such as `FileSystemPort.partitionType`. */
  readonly typeGuid: string;
}

/** A Partition `addPartition` writes into a free space of a GPT (platform 0017). */
export interface NewPartitionInFreeSpace {
  /** A `FreeSpace`'s own start, as `readLayout` gives it now. */
  readonly startBytes: number;
  /** Whole MiB of at least `MIN_POOL_PARTITION_BYTES`, or `"rest"` for the whole free space. */
  readonly sizeBytes: number | "rest";
  readonly typeGuid: string;
}

export const MIB = 1024 * 1024;
export const MAX_NEW_PARTITIONS = 16;
/** The least ZFS takes for a device (`SPA_MINDEVSIZE`): a smaller free space isn't offered for a Pool. */
export const MIN_POOL_PARTITION_BYTES = 64 * MIB;
/** GPT numbers a Partition can have; `addPartition` takes the lowest one not used. */
export const MAX_GPT_PARTITION_NUMBER = 128;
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

/**
 * The free spaces of a GPT (platform 0017): the gaps between its Partitions, from the first MiB to the last, each
 * start rounded up and end rounded down to whole MiB, those under `MIN_POOL_PARTITION_BYTES` left out, by start.
 */
export function freeSpacesOf(diskSizeBytes: number, partitions: readonly Pick<Partition, "startBytes" | "sizeBytes">[]): FreeSpace[] {
  const end = Math.floor(diskSizeBytes / MIB) * MIB - MIB;
  const spaces: FreeSpace[] = [];
  let cursor = MIB;
  for (const { startBytes, sizeBytes } of partitions.toSorted((a, b) => a.startBytes - b.startBytes)) {
    pushFreeSpace(spaces, cursor, Math.min(startBytes, end));
    cursor = Math.max(cursor, startBytes + sizeBytes);
  }
  pushFreeSpace(spaces, cursor, end);
  return spaces;
}

function pushFreeSpace(spaces: FreeSpace[], fromBytes: number, toBytes: number): void {
  const startBytes = Math.ceil(fromBytes / MIB) * MIB;
  const sizeBytes = Math.floor(toBytes / MIB) * MIB - startBytes;
  if (sizeBytes >= MIN_POOL_PARTITION_BYTES) spaces.push({ startBytes, sizeBytes });
}

/** Where `addPartition` writes a Partition: its GPT number, and its start and size in bytes. */
export interface PlannedPartition {
  readonly number: number;
  readonly startBytes: number;
  readonly sizeBytes: number;
}

/**
 * Where `addPartition` puts the Partition asked on a disk with this layout (platform 0017), or why it can't, before
 * anything is written: a GPT, a type that is a GUID, a start that is a free space's own, a size of whole MiB of at least
 * `MIN_POOL_PARTITION_BYTES` that fits it (`"rest"` takes it all), and a GPT number left. The number is the lowest
 * one not used.
 */
export function planPartitionInFreeSpace(
  layout: DiskLayout,
  { startBytes, sizeBytes, typeGuid }: NewPartitionInFreeSpace,
): PlannedPartition | string {
  if (layout.tableType !== "gpt") return "The disk has no GPT: a Partition is only added to a GPT.";
  if (!GUID.test(typeGuid)) return `The Partition has a type that is not a GUID: ${JSON.stringify(typeGuid)}.`;
  const space = layout.freeSpaces.find((candidate) => candidate.startBytes === startBytes);
  if (space === undefined) return `${startBytes} bytes is not where a free space of the disk starts.`;
  const size = sizeBytes === "rest" ? space.sizeBytes : sizeBytes;
  if (!Number.isSafeInteger(size) || size % MIB !== 0 || size < MIN_POOL_PARTITION_BYTES) {
    return `A Partition must be a whole number of MiB of at least ${MIN_POOL_PARTITION_BYTES / MIB} MiB, not ${size} bytes.`;
  }
  if (size > space.sizeBytes) return `The Partition needs ${size} bytes; the free space at ${startBytes} has ${space.sizeBytes}.`;
  const used = new Set(layout.partitions.map((partition) => partition.number));
  const number = Array.from({ length: MAX_GPT_PARTITION_NUMBER }, (_, index) => index + 1).find((candidate) => !used.has(candidate));
  if (number === undefined) return `The disk's GPT has all ${MAX_GPT_PARTITION_NUMBER} partition numbers in use.`;
  return { number, startBytes, sizeBytes: size };
}

/**
 * What differs between a table read before `addPartition` and one read after: a Partition that was there and is gone
 * or changed its unique id, start or size, and the new one missing, without a unique id, or not at the start and size
 * planned. Empty when the table is as it should be.
 */
export function partitionChanges(before: readonly Partition[], after: readonly Partition[], planned: PlannedPartition): string[] {
  const changes: string[] = [];
  const byNumber = new Map(after.map((partition) => [partition.number, partition]));
  for (const old of before) {
    const now = byNumber.get(old.number);
    if (now === undefined) changes.push(`partition ${old.number} is gone`);
    else {
      const differs = (["uuid", "startBytes", "sizeBytes"] as const).filter((field) => now[field] !== old[field]);
      if (differs.length > 0) changes.push(`partition ${old.number} changed its ${differs.join(", ")}`);
    }
  }
  const added = byNumber.get(planned.number);
  if (added === undefined) changes.push(`partition ${planned.number} isn't there`);
  else {
    if (added.uuid === "") changes.push(`partition ${planned.number} has no unique id`);
    if (added.startBytes !== planned.startBytes || added.sizeBytes !== planned.sizeBytes) {
      changes.push(
        `partition ${planned.number} is ${added.sizeBytes} bytes at ${added.startBytes}, not ${planned.sizeBytes} at ${planned.startBytes}`,
      );
    }
  }
  return changes;
}

/**
 * A partition's kernel name, as `DiskSignature.device` names it: `sdb1` of `sdb`, but `loop0p1` of `loop0`, as a disk
 * whose name ends in a digit separates the number with `p`.
 */
export function partitionDeviceName(disk: string, number: number): string {
  return /\d$/.test(disk) ? `${disk}p${String(number)}` : `${disk}${String(number)}`;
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
   * Writes one Partition into a free space of the disk's GPT, at the free space's start, with the lowest GPT number
   * not used, never `--clear` or `--force`, then waits for udev (platform 0017). Refuses a disk without a GPT, a start
   * that isn't a free space's own, and a size that isn't whole MiB of at least `MIN_POOL_PARTITION_BYTES` or doesn't
   * fit (`invalid-partitions`), before writing anything. Reads the table again after and throws `layout-changed` when
   * a Partition that was there changed its number, unique id, start or size, or the new one isn't there as asked.
   * Answers the new Partition.
   */
  addPartition(disk: string, partition: NewPartitionInFreeSpace): Promise<Partition>;
  /**
   * The Whole disk's stable path, its `/dev/disk/by-id/usb-…` link, for a pool made on the whole disk. Throws
   * `DiskPreparationFailed` with `not-found` when no `usb-` link resolves to the disk, so a disk not behind USB never
   * gets one.
   */
  wholeDiskRef(disk: string): Promise<DeviceRef>;
}
