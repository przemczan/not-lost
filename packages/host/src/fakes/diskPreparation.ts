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
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { FailureInjector } from "./failure.ts";

export type FakeDiskPreparationOperation = "readLayout" | "wipe" | "writePartitionTable";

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
}

interface FakeDisk {
  readonly sizeBytes: number;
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

  addDisk({ name, sizeBytes = DEFAULT_SIZE_BYTES, partitions = [], fileSystem = null }: FakeDiskSeed): void {
    this.disks.set(name, {
      sizeBytes,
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
