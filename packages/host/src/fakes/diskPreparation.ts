import { DiskPreparationFailed, InvalidBlockDevice } from "../errors.ts";
import {
  MIB,
  fixedPartitionBytes,
  freeSpacesOf,
  isEmptyLayout,
  newPartitionsProblem,
  planPartitionInFreeSpace,
  usablePartitionBytes,
  type DiskLayout,
  type DiskPreparationPort,
  type DiskSignature,
  type NewPartition,
  type NewPartitionInFreeSpace,
  type Partition,
} from "../ports/diskPreparation.ts";
import { assertDeviceRef, type DeviceLabel, type DeviceLabelState, type DeviceRef } from "../ports/fileSystem.ts";
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import { FailureInjector } from "./failure.ts";

export type FakeDiskPreparationOperation = "readLayout" | "wipe" | "writePartitionTable" | "addPartition" | "wholeDiskRef";

export interface FakePartitionSeed {
  readonly sizeBytes: number;
  /** Default right after the partition before it, the first from 1 MiB. */
  readonly startBytes?: number;
  /** Default the Linux data type. */
  readonly typeGuid?: string;
  /** Such as `zfs_member`, as `lsblk` shows it; default none. */
  readonly fileSystem?: string | null;
  readonly label?: string | null;
  /** Every signature `wipefs` finds on it, such as `["zfs_member", "ext4"]`. Default its `fileSystem`, if any. */
  readonly signatures?: readonly string[];
  /** The ZFS label `zdb -l` reads on it, such as a destroyed pool's. Default none. */
  readonly zfsLabel?: DeviceLabel | null;
}

export interface FakeDiskSeed {
  /** A kernel name, such as `sdb`. */
  readonly name: string;
  /** Default 1 TB. */
  readonly sizeBytes?: number;
  /** A GPT with these partitions, numbered from 1. Default none, and no table. */
  readonly partitions?: readonly FakePartitionSeed[];
  /** Default a GPT when it has partitions, else none; `"dos"` for an MBR holding `partitions`. */
  readonly tableType?: "gpt" | "dos" | null;
  /** Default 512. */
  readonly logicalSectorBytes?: number;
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

interface FakePartition extends Partition {
  /** What `wipefs` finds on it. */
  readonly signatures: readonly string[];
  readonly zfsLabel: DeviceLabel | null;
}

interface FakeDisk {
  readonly sizeBytes: number;
  readonly logicalSectorBytes: number;
  readonly usbLink: boolean;
  tableType: "gpt" | "dos" | null;
  partitions: FakePartition[];
  fileSystem: string | null;
}

const DEFAULT_SIZE_BYTES = 1_000_000_000_000;
const LINUX_DATA_TYPE = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";

/**
 * In-memory disks with the real adapter's refusals and 1 MiB alignment. A GPT shows the signatures `wipefs` reports
 * for one: both GPT headers and the protective MBR. A Partition may carry a ZFS label, which `FakeFileSystem` writes
 * and reads as `zpool` and `zdb -l` do.
 */
export class FakeDiskPreparation implements DiskPreparationPort {
  readonly failures = new FailureInjector();
  /** Kernel names wiped, in order. */
  readonly wiped: string[] = [];
  private readonly disks = new Map<string, FakeDisk>();
  private uuidCounter = 0;

  addDisk({
    name,
    sizeBytes = DEFAULT_SIZE_BYTES,
    partitions = [],
    tableType,
    logicalSectorBytes = 512,
    fileSystem = null,
    usbLink = true,
  }: FakeDiskSeed): void {
    let next = MIB;
    this.disks.set(name, {
      sizeBytes,
      logicalSectorBytes,
      usbLink,
      tableType: tableType === undefined ? (partitions.length > 0 ? "gpt" : null) : tableType,
      partitions: partitions.map((seed, index) => {
        const startBytes = seed.startBytes ?? next;
        next = startBytes + seed.sizeBytes;
        const found = seed.fileSystem ?? null;
        return {
          number: index + 1,
          uuid: this.nextUuid(),
          typeGuid: seed.typeGuid ?? LINUX_DATA_TYPE,
          startBytes,
          sizeBytes: seed.sizeBytes,
          fileSystem: found,
          label: seed.label ?? null,
          signatures: seed.signatures ?? (found === null ? [] : [found]),
          zfsLabel: seed.zfsLabel ?? null,
        };
      }),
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
    let startBytes = MIB;
    entry.partitions = partitions.map(({ sizeBytes, typeGuid }, index) => {
      const size = sizeBytes === "rest" ? Math.floor((usable - fixed) / MIB) * MIB : sizeBytes;
      const partition = this.newPartition(index + 1, typeGuid, startBytes, size);
      startBytes += size;
      return partition;
    });
    return entry.partitions.map(partitionOf);
  }

  async addPartition(disk: string, asked: NewPartitionInFreeSpace): Promise<Partition> {
    const entry = this.requireDisk(disk);
    const planned = planPartitionInFreeSpace(layoutOf(disk, entry), asked);
    if (typeof planned === "string") throw new DiskPreparationFailed(disk, "invalid-partitions", `${disk}: ${planned}`);
    this.failures.check("addPartition");
    const added = this.newPartition(planned.number, asked.typeGuid, planned.startBytes, planned.sizeBytes);
    entry.partitions = [...entry.partitions, added].toSorted((a, b) => a.number - b.number);
    return partitionOf(added);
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
    }
    const found = this.partitionAt(ref);
    if (found === undefined) return null;
    const { disk, partition } = found;
    const inUse = partition.fileSystem !== null || partition.signatures.length > 0;
    return { disk, partitionUuid: partition.uuid, partitionNumber: partition.number, inUse };
  }

  /** The ZFS label on the Partition a by-partuuid path stands for, as `zdb -l` reads it; null for none, or a Whole disk. */
  labelAt(ref: DeviceRef): DeviceLabel | null {
    assertDeviceRef(ref);
    return this.partitionAt(ref)?.partition.zfsLabel ?? null;
  }

  /** Sets the state in every label of the pool with this GUID, as `zpool export`, `import` and `destroy` do. */
  setLabelState(poolGuid: string, state: DeviceLabelState): void {
    for (const entry of this.disks.values()) {
      entry.partitions = entry.partitions.map((partition) =>
        partition.zfsLabel?.poolGuid === poolGuid ? { ...partition, zfsLabel: { ...partition.zfsLabel, state } } : partition,
      );
    }
  }

  /**
   * Seeds the ZFS label on the Partition a by-partuuid path stands for, leaving its signatures as they are, such as
   * another pool's label written over it since. Throws when the ref resolves to no Partition.
   */
  setDeviceLabel(ref: DeviceRef, zfsLabel: DeviceLabel | null): void {
    assertDeviceRef(ref);
    const found = this.partitionAt(ref);
    const entry = found === undefined ? undefined : this.disks.get(found.disk);
    if (found === undefined || entry === undefined) throw new Error(`No fake partition at ${ref}.`);
    entry.partitions = entry.partitions.map((partition) => (partition === found.partition ? { ...partition, zfsLabel } : partition));
  }

  /**
   * Marks a device as a member of the pool `pool`, as `zpool create` leaves it: a Partition gets `zfs_member` with the
   * pool's name and an active label, and a Whole disk the GPT ZFS writes on it, partition 1 carrying `zfs_member` and
   * a label with `wholeDisk`. Throws when the ref resolves to nothing.
   */
  setPoolSignature(ref: DeviceRef, pool: string, poolGuid: string): void {
    const target = this.resolveRef(ref);
    if (target === null) throw new Error(`No fake disk or partition at ${ref}.`);
    const entry = this.disks.get(target.disk);
    if (entry === undefined) throw new Error(`No fake disk ${target.disk}.`);
    const member = (wholeDisk: boolean) => ({
      fileSystem: "zfs_member",
      label: pool,
      signatures: ["zfs_member"],
      zfsLabel: { poolName: pool, poolGuid, state: "active" as const, wholeDisk },
    });
    if (target.partitionNumber !== null) {
      entry.partitions = entry.partitions.map((partition) =>
        partition.number === target.partitionNumber ? { ...partition, ...member(false) } : partition,
      );
      return;
    }
    entry.tableType = "gpt";
    entry.fileSystem = null;
    const size = Math.floor(usablePartitionBytes(entry.sizeBytes) / MIB) * MIB;
    entry.partitions = [{ ...this.newPartition(1, ZFS_PARTITION_TYPE, MIB, size), ...member(true) }];
  }

  /**
   * Removes a pool's `zfs_member` label from the device a stable path stands for, as `zpool labelclear` does: the
   * Partition's, or the Whole disk's own. Any other signature on it stays; a device with no ZFS label is left as it is.
   */
  clearPoolSignature(ref: DeviceRef): void {
    const target = this.resolveRef(ref);
    const entry = target === null ? undefined : this.disks.get(target.disk);
    if (target === null || entry === undefined) return;
    if (target.partitionNumber === null) {
      if (entry.fileSystem === "zfs_member") entry.fileSystem = null;
      return;
    }
    entry.partitions = entry.partitions.map((partition) => {
      if (partition.number !== target.partitionNumber) return partition;
      if (partition.fileSystem !== "zfs_member" && !partition.signatures.includes("zfs_member")) return partition;
      const signatures = partition.signatures.filter((signature) => signature !== "zfs_member");
      return { ...partition, fileSystem: null, label: null, signatures, zfsLabel: null };
    });
  }

  private requireDisk(disk: string): FakeDisk {
    if (!KERNEL_DISK_NAME.test(disk)) throw new InvalidBlockDevice(disk);
    const entry = this.disks.get(disk);
    if (entry === undefined) throw new DiskPreparationFailed(disk, "not-found", `lsblk: /dev/${disk}: not a block device`);
    return entry;
  }

  /** The Partition a by-partuuid path stands for, on any disk. */
  private partitionAt(ref: DeviceRef): { disk: string; partition: FakePartition } | undefined {
    for (const [disk, entry] of this.disks) {
      const partition = entry.partitions.find((candidate) => ref.toLowerCase() === `${PARTUUID_PREFIX}${candidate.uuid}`);
      if (partition !== undefined) return { disk, partition };
    }
    return undefined;
  }

  private newPartition(number: number, typeGuid: string, startBytes: number, sizeBytes: number): FakePartition {
    const uuid = this.nextUuid();
    return {
      number,
      uuid,
      typeGuid: typeGuid.toUpperCase(),
      startBytes,
      sizeBytes,
      fileSystem: null,
      label: null,
      signatures: [],
      zfsLabel: null,
    };
  }

  private nextUuid(): string {
    return `00000000-0000-4000-8000-${String(++this.uuidCounter).padStart(12, "0")}`;
  }
}

/** A Partition as the port answers it, without what only the fake keeps. */
function partitionOf({ signatures: _signatures, zfsLabel: _zfsLabel, ...partition }: FakePartition): Partition {
  return partition;
}

function layoutOf(disk: string, entry: FakeDisk): DiskLayout {
  const signatures: DiskSignature[] = [];
  if (entry.tableType === "gpt")
    signatures.push({ device: disk, type: "gpt" }, { device: disk, type: "gpt" }, { device: disk, type: "PMBR" });
  if (entry.tableType === "dos") signatures.push({ device: disk, type: "dos" });
  if (entry.fileSystem !== null) signatures.push({ device: disk, type: entry.fileSystem });
  for (const partition of entry.partitions) {
    for (const type of partition.signatures) signatures.push({ device: `${disk}${partition.number}`, type });
  }
  return {
    sizeBytes: entry.sizeBytes,
    logicalSectorBytes: entry.logicalSectorBytes,
    tableType: entry.tableType,
    partitions: entry.partitions.map(partitionOf),
    freeSpaces: entry.tableType === "gpt" ? freeSpacesOf(entry.sizeBytes, entry.partitions) : [],
    signatures,
  };
}
