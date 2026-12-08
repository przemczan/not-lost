import { DiskPreparationFailed, InvalidBlockDevice } from "../errors.ts";
import {
  MIB,
  fixedPartitionBytes,
  isEmptyLayout,
  newPartitionsProblem,
  usablePartitionBytes,
  type DiskLayout,
  type DiskPreparationPort,
  type DiskSignature,
  type NewPartition,
  type Partition,
} from "../ports/diskPreparation.ts";
import { assertDeviceRef, type DeviceRef } from "../ports/fileSystem.ts";
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import { FailureInjector } from "./failure.ts";

export type FakeDiskPreparationOperation = "readLayout" | "wipe" | "writePartitionTable" | "wholeDiskRef";

export interface FakePartitionSeed {
  readonly sizeBytes: number;
  /** Default the Linux data type. */
  readonly typeGuid?: string;
  /** Such as `zfs_member`; default none. */
  readonly fileSystem?: string | null;
  readonly label?: string | null;
}

export interface FakeDiskSeed {
  /** A kernel name, such as `sdb`. */
  readonly name: string;
  /** Default 1 TB. */
  readonly sizeBytes?: number;
  /** A GPT with these partitions, numbered from 1. Default none, and no table. */
  readonly partitions?: readonly FakePartitionSeed[];
  /** A signature on the whole disk, such as `zfs_member` for a pool on a Whole disk. Default none. */
  readonly fileSystem?: string | null;
  /**
   * Whether udev gives it a `/dev/disk/by-id/usb-…` link (`fakeWholeDiskRef`). Default true; false for a disk not
   * behind USB, whose `wholeDiskRef` throws `not-found`.
   */
  readonly usbLink?: boolean;
}

/** What a `DeviceRef` stands for on the fake disks: a Partition (by-partuuid), or a Whole disk (its by-id link). */
export interface FakeDeviceTarget {
  readonly disk: string;
  /** The Partition's unique id, lower case; null for a Whole disk. */
  readonly partitionUuid: string | null;
  /** The Partition's number; null for a Whole disk. */
  readonly partitionNumber: number | null;
  /**
   * Something is on it that `zpool create` without `-f` refuses: a file system on the Partition, or a partition table
   * or a signature on the Whole disk.
   */
  readonly inUse: boolean;
}

/** The `/dev/disk/by-id/usb-…` link the fake gives a disk with a USB link. */
export function fakeWholeDiskRef(disk: string): DeviceRef {
  return `/dev/disk/by-id/usb-Fake_Disk_${disk}-0:0`;
}

const PARTUUID_PREFIX = "/dev/disk/by-partuuid/";

interface FakeDisk {
  readonly sizeBytes: number;
  readonly usbLink: boolean;
  tableType: "gpt" | null;
  partitions: Partition[];
  fileSystem: string | null;
}

const DEFAULT_SIZE_BYTES = 1_000_000_000_000;
const LINUX_DATA_TYPE = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";

/**
 * In-memory disks with the real adapter's refusals and 1 MiB alignment. A GPT shows the signatures `wipefs` reports
 * for one: both GPT headers and the protective MBR.
 */
export class FakeDiskPreparation implements DiskPreparationPort {
  readonly failures = new FailureInjector();
  /** Kernel names wiped, in order. */
  readonly wiped: string[] = [];
  private readonly disks = new Map<string, FakeDisk>();
  private uuidCounter = 0;

  addDisk({ name, sizeBytes = DEFAULT_SIZE_BYTES, partitions = [], fileSystem = null, usbLink = true }: FakeDiskSeed): void {
    this.disks.set(name, {
      sizeBytes,
      usbLink,
      tableType: partitions.length > 0 ? "gpt" : null,
      partitions: partitions.map((seed, index) => ({
        number: index + 1,
        uuid: this.nextUuid(),
        typeGuid: seed.typeGuid ?? LINUX_DATA_TYPE,
        sizeBytes: seed.sizeBytes,
        fileSystem: seed.fileSystem ?? null,
        label: seed.label ?? null,
      })),
      fileSystem,
    });
  }

  async readLayout(disk: string): Promise<DiskLayout> {
    const entry = this.requireDisk(disk);
    this.failures.check("readLayout");
    return layoutOf(disk, entry);
  }

  async wipe(disk: string): Promise<void> {
    const entry = this.requireDisk(disk);
    this.failures.check("wipe");
    entry.tableType = null;
    entry.partitions = [];
    entry.fileSystem = null;
    this.wiped.push(disk);
  }

  async writePartitionTable(disk: string, partitions: readonly NewPartition[]): Promise<Partition[]> {
    const entry = this.requireDisk(disk);
    const problem = newPartitionsProblem(partitions);
    if (problem !== null) throw new DiskPreparationFailed(disk, "invalid-partitions", problem);
    if (!isEmptyLayout(layoutOf(disk, entry))) {
      throw new DiskPreparationFailed(disk, "not-empty", `${disk} already has a partition table or a signature: wipe it first.`);
    }
    const usable = usablePartitionBytes(entry.sizeBytes);
    const fixed = fixedPartitionBytes(partitions);
    const needed = fixed + (partitions.at(-1)?.sizeBytes === "rest" ? MIB : 0);
    if (needed > usable)
      throw new DiskPreparationFailed(disk, "invalid-partitions", `The partitions need ${needed} bytes; ${disk} has room for ${usable}.`);
    this.failures.check("writePartitionTable");
    entry.tableType = "gpt";
    entry.partitions = partitions.map(({ sizeBytes, typeGuid }, index) => ({
      number: index + 1,
      uuid: this.nextUuid(),
      typeGuid: typeGuid.toUpperCase(),
      sizeBytes: sizeBytes === "rest" ? Math.floor((usable - fixed) / MIB) * MIB : sizeBytes,
      fileSystem: null,
      label: null,
    }));
    return entry.partitions.map((partition) => ({ ...partition }));
  }

  async wholeDiskRef(disk: string): Promise<DeviceRef> {
    const entry = this.requireDisk(disk);
    this.failures.check("wholeDiskRef");
    if (!entry.usbLink) throw new DiskPreparationFailed(disk, "not-found", `No /dev/disk/by-id/usb- link resolves to ${disk}.`);
    return fakeWholeDiskRef(disk);
  }

  /**
   * The disk or Partition a stable path stands for, as udev would resolve it: a Partition's by-partuuid link, or a
   * disk's by-id `usb-` link; null for anything else. Throws `InvalidBlockDevice` for what is not a `DeviceRef`.
   */
  resolveRef(ref: DeviceRef): FakeDeviceTarget | null {
    assertDeviceRef(ref);
    for (const [disk, entry] of this.disks) {
      if (entry.usbLink && ref === fakeWholeDiskRef(disk)) {
        return { disk, partitionUuid: null, partitionNumber: null, inUse: !isEmptyLayout(layoutOf(disk, entry)) };
      }
      const partition = entry.partitions.find((candidate) => ref.toLowerCase() === `${PARTUUID_PREFIX}${candidate.uuid}`);
      if (partition !== undefined) {
        return { disk, partitionUuid: partition.uuid, partitionNumber: partition.number, inUse: partition.fileSystem !== null };
      }
    }
    return null;
  }

  /**
   * Marks a device as a member of the pool `pool`, as `zpool create` leaves it: a Partition gets `zfs_member` with the
   * pool's name, and a Whole disk the GPT ZFS writes on it, partition 1 carrying `zfs_member`. Throws when the ref
   * resolves to nothing.
   */
  setPoolSignature(ref: DeviceRef, pool: string): void {
    const target = this.resolveRef(ref);
    if (target === null) throw new Error(`No fake disk or partition at ${ref}.`);
    const entry = this.disks.get(target.disk);
    if (entry === undefined) throw new Error(`No fake disk ${target.disk}.`);
    if (target.partitionNumber !== null) {
      entry.partitions = entry.partitions.map((partition) =>
        partition.number === target.partitionNumber ? { ...partition, fileSystem: "zfs_member", label: pool } : partition,
      );
      return;
    }
    entry.tableType = "gpt";
    entry.fileSystem = null;
    entry.partitions = [
      {
        number: 1,
        uuid: this.nextUuid(),
        typeGuid: ZFS_PARTITION_TYPE,
        sizeBytes: Math.floor(usablePartitionBytes(entry.sizeBytes) / MIB) * MIB,
        fileSystem: "zfs_member",
        label: pool,
      },
    ];
  }

  /**
   * Removes a pool's `zfs_member` label from the device a stable path stands for, as `zpool labelclear` does: the
   * Partition's, or the Whole disk's own. A device with another file system, or none, is left as it is.
   */
  clearPoolSignature(ref: DeviceRef): void {
    const target = this.resolveRef(ref);
    const entry = target === null ? undefined : this.disks.get(target.disk);
    if (target === null || entry === undefined) return;
    if (target.partitionNumber === null) {
      if (entry.fileSystem === "zfs_member") entry.fileSystem = null;
      return;
    }
    entry.partitions = entry.partitions.map((partition) =>
      partition.number === target.partitionNumber && partition.fileSystem === "zfs_member"
        ? { ...partition, fileSystem: null, label: null }
        : partition,
    );
  }

  private requireDisk(disk: string): FakeDisk {
    if (!KERNEL_DISK_NAME.test(disk)) throw new InvalidBlockDevice(disk);
    const entry = this.disks.get(disk);
    if (entry === undefined) throw new DiskPreparationFailed(disk, "not-found", `lsblk: /dev/${disk}: not a block device`);
    return entry;
  }

  private nextUuid(): string {
    return `00000000-0000-4000-8000-${String(++this.uuidCounter).padStart(12, "0")}`;
  }
}

function layoutOf(disk: string, entry: FakeDisk): DiskLayout {
  const signatures: DiskSignature[] = [];
  if (entry.tableType === "gpt")
    signatures.push({ device: disk, type: "gpt" }, { device: disk, type: "gpt" }, { device: disk, type: "PMBR" });
  if (entry.fileSystem !== null) signatures.push({ device: disk, type: entry.fileSystem });
  for (const partition of entry.partitions) {
    if (partition.fileSystem !== null) signatures.push({ device: `${disk}${partition.number}`, type: partition.fileSystem });
  }
  return {
    sizeBytes: entry.sizeBytes,
    tableType: entry.tableType,
    partitions: entry.partitions.map((partition) => ({ ...partition })),
    signatures,
  };
}
