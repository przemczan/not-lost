import { randomUUID } from "node:crypto";
import { LSBLK_COLUMNS } from "../../src/real/parse/diskLayout.ts";
import type { CommandResult } from "../../src/real/runner.ts";
import { RecordingRunner } from "./recordingRunner.ts";

const MIB = 1024 * 1024;
/** The unit lsblk's `START` counts in, whatever the disk's logical sector size. */
const START_UNIT = 512;
/** The sectors a GPT's backup header and entries take at the end of the disk. */
const BACKUP_GPT_SECTORS = 33;

export interface SimulatedPartitionSeed {
  readonly sizeBytes: number;
  readonly typeGuid: string;
  /** Default right after the partition before it, from the first MiB. */
  readonly startBytes?: number;
  /** Such as `zfs_member`. */
  readonly fileSystem?: string;
  readonly label?: string;
}

export interface SimulatedDiskOptions {
  /** Default a GPT when partitions are given, else none. */
  readonly tableType?: "gpt" | "dos" | null;
  /** Default 512. */
  readonly logicalSectorBytes?: number;
}

interface SimulatedPartition {
  readonly number: number;
  readonly uuid: string;
  /** Lower case, as lsblk prints it. */
  readonly typeGuid: string;
  readonly startBytes: number;
  readonly sizeBytes: number;
  fileSystem: string | null;
  label: string | null;
}

interface SimulatedDisk {
  readonly sizeBytes: number;
  readonly logicalSectorBytes: number;
  tableType: "gpt" | "dos" | null;
  /** By number. */
  partitions: SimulatedPartition[];
}

/**
 * Disks behind a `RecordingRunner` that answer the commands `RealDiskPreparationPort` runs as util-linux, sgdisk and
 * udevadm would, in lsblk(8)'s and wipefs(8)'s `--json` formats. Anything else fails with exit 127, so an unexpected
 * command shows.
 */
export class DiskSimulator {
  readonly runner = new RecordingRunner().replyAlways((argv) => this.answer(argv));
  private readonly disks = new Map<string, SimulatedDisk>();
  /** Bytes the next partition `sgdisk --new` adds is moved by, to show a table that isn't as asked. */
  private skewBytes = 0;

  addDisk(name: string, sizeBytes: number, partitions?: readonly SimulatedPartitionSeed[], options: SimulatedDiskOptions = {}): void {
    let next = MIB;
    this.disks.set(name, {
      sizeBytes,
      logicalSectorBytes: options.logicalSectorBytes ?? 512,
      tableType: options.tableType === undefined ? (partitions === undefined ? null : "gpt") : options.tableType,
      partitions: (partitions ?? []).map(({ sizeBytes: size, typeGuid, startBytes = next, fileSystem, label }, index) => {
        next = startBytes + size;
        return {
          number: index + 1,
          uuid: randomUUID(),
          typeGuid: typeGuid.toLowerCase(),
          startBytes,
          sizeBytes: size,
          fileSystem: fileSystem ?? null,
          label: label ?? null,
        };
      }),
    });
  }

  /** The next partition `sgdisk --new` writes lands `bytes` away from where it was asked, as a misbehaving tool's would. */
  skewNextNewPartition(bytes: number): void {
    this.skewBytes = bytes;
  }

  private answer(argv: readonly string[]): Partial<CommandResult> {
    const [command, ...args] = argv;
    const devicePath = args.at(-1) ?? "";
    if (command === "udevadm" && args.join(" ") === "settle") return {};
    if (!devicePath.startsWith("/dev/")) return unexpected(argv);
    const device = devicePath.slice("/dev/".length);
    const found = this.find(device);
    if (found === undefined) {
      if (command === "lsblk") return { exitCode: 32, stderr: `lsblk: ${devicePath}: not a block device\n` };
      return { exitCode: 1, stderr: `${command}: error: ${devicePath}: probing initialization failed: No such file or directory\n` };
    }
    const { disk, name, partition } = found;
    const options = args.slice(0, -1).join(" ");

    if (command === "lsblk" && options === `--json --bytes -o ${LSBLK_COLUMNS}` && partition === undefined) {
      return { stdout: lsblkJson(name, disk) };
    }
    if (command === "wipefs" && options === "--no-act --json") return { stdout: wipefsJson(device, disk, partition) };
    if (command === "wipefs" && options === "--all") {
      if (partition === undefined) {
        disk.tableType = null;
        disk.partitions = [];
      } else {
        partition.fileSystem = null;
        partition.label = null;
      }
      return {};
    }
    if (command === "sgdisk" && options === "--zap-all" && partition === undefined) {
      disk.tableType = null;
      disk.partitions = [];
      return {};
    }
    if (command === "sgdisk" && args[0] === "--clear" && partition === undefined) return this.writeTable(disk, args.slice(1, -1));
    if (command === "sgdisk" && args.length === 3 && partition === undefined) return this.addPartition(disk, args.slice(0, -1));
    return unexpected(argv);
  }

  private find(device: string): { disk: SimulatedDisk; name: string; partition?: SimulatedPartition } | undefined {
    const disk = this.disks.get(device);
    if (disk !== undefined) return { disk, name: device };
    for (const [name, candidate] of this.disks) {
      const partition = candidate.partitions.find((each) => partitionName(name, each.number) === device);
      if (partition !== undefined) return { disk: candidate, name, partition };
    }
    return undefined;
  }

  /** `--new=<n>:0:+<MiB>M` or `--new=<n>:0:0`, each followed by `--typecode=<n>:<GUID>`, from the first MiB on. */
  private writeTable(disk: SimulatedDisk, args: readonly string[]): Partial<CommandResult> {
    const partitions: SimulatedPartition[] = [];
    let start = MIB;
    const lastUsable = lastUsableByte(disk);
    for (let index = 0; index < args.length; index += 2) {
      const number = index / 2 + 1;
      const size = new RegExp(`^--new=${number}:0:(?:\\+(\\d+)M|(0))$`).exec(args[index] ?? "");
      const type = new RegExp(`^--typecode=${number}:([0-9A-F-]{36})$`).exec(args[index + 1] ?? "");
      if (size === null || type?.[1] === undefined) return { exitCode: 1, stderr: `Unexpected sgdisk arguments: ${args.join(" ")}\n` };
      const sizeBytes = size[1] === undefined ? lastUsable - start : Number(size[1]) * MIB;
      if (sizeBytes <= 0 || start + sizeBytes > lastUsable) {
        return {
          exitCode: 4,
          stderr: `Could not create partition ${number} from ${start / disk.logicalSectorBytes} to ${(start + sizeBytes) / disk.logicalSectorBytes - 1}\n`,
        };
      }
      partitions.push(newPartition(number, type[1], start, sizeBytes));
      start += sizeBytes;
    }
    disk.tableType = "gpt";
    disk.partitions = partitions;
    return { stdout: "Creating new GPT entries in memory.\nThe operation has completed successfully.\n" };
  }

  /** `--new=<n>:<first>:<last> --typecode=<n>:<GUID>` on an existing GPT: sectors in the disk's logical sector size. */
  private addPartition(disk: SimulatedDisk, args: readonly string[]): Partial<CommandResult> {
    const range = /^--new=(\d+):(\d+):(\d+)$/.exec(args[0] ?? "");
    const number = Number(range?.[1]);
    const type = new RegExp(`^--typecode=${number}:([0-9A-F-]{36})$`).exec(args[1] ?? "");
    if (range === null || type?.[1] === undefined) return { exitCode: 1, stderr: `Unexpected sgdisk arguments: ${args.join(" ")}\n` };
    if (disk.tableType !== "gpt") return { exitCode: 3, stderr: "Problem: the disk has no GPT; sgdisk would convert it.\n" };
    const sector = disk.logicalSectorBytes;
    const startBytes = Number(range[2]) * sector + this.skewBytes;
    const sizeBytes = (Number(range[3]) + 1) * sector - Number(range[2]) * sector;
    this.skewBytes = 0;
    const overlaps = disk.partitions.some(
      (partition) => startBytes < partition.startBytes + partition.sizeBytes && partition.startBytes < startBytes + sizeBytes,
    );
    if (number < 1 || number > 128 || disk.partitions.some((partition) => partition.number === number) || overlaps) {
      return { exitCode: 4, stderr: `Could not create partition ${number} from ${range[2]} to ${range[3]}\n` };
    }
    if (startBytes < 34 * sector || startBytes + sizeBytes > lastUsableByte(disk)) {
      return { exitCode: 4, stderr: `Could not create partition ${number} from ${range[2]} to ${range[3]}\n` };
    }
    disk.partitions = [...disk.partitions, newPartition(number, type[1], startBytes, sizeBytes)].toSorted((a, b) => a.number - b.number);
    return { stdout: "The operation has completed successfully.\n" };
  }
}

function newPartition(number: number, typeGuid: string, startBytes: number, sizeBytes: number): SimulatedPartition {
  return { number, uuid: randomUUID(), typeGuid: typeGuid.toLowerCase(), startBytes, sizeBytes, fileSystem: null, label: null };
}

/** The byte after the last a partition may take: the backup GPT is behind it. */
function lastUsableByte(disk: SimulatedDisk): number {
  return disk.sizeBytes - (BACKUP_GPT_SECTORS + 1) * disk.logicalSectorBytes;
}

function partitionName(disk: string, number: number): string {
  return /\d$/.test(disk) ? `${disk}p${number}` : `${disk}${number}`;
}

function unexpected(argv: readonly string[]): Partial<CommandResult> {
  return { exitCode: 127, stderr: `The disk simulator does not answer ${JSON.stringify(argv)}\n` };
}

function lsblkJson(name: string, disk: SimulatedDisk): string {
  const device = {
    name,
    partuuid: null,
    parttype: null,
    size: disk.sizeBytes,
    fstype: null,
    label: null,
    pttype: disk.tableType,
    start: null,
    "log-sec": disk.logicalSectorBytes,
    ...(disk.partitions.length > 0
      ? {
          children: disk.partitions.map((partition) => ({
            name: partitionName(name, partition.number),
            partuuid: partition.uuid,
            parttype: partition.typeGuid,
            size: partition.sizeBytes,
            fstype: partition.fileSystem,
            label: partition.label,
            pttype: disk.tableType,
            start: partition.startBytes / START_UNIT,
            "log-sec": disk.logicalSectorBytes,
          })),
        }
      : {}),
  };
  return `${JSON.stringify({ blockdevices: [device] }, null, 3)}\n`;
}

/** wipefs prints nothing at all when it finds no signature. */
function wipefsJson(device: string, disk: SimulatedDisk, partition: SimulatedPartition | undefined): string {
  const table =
    disk.tableType === "gpt"
      ? [
          { device, offset: "0x200", type: "gpt", uuid: null, label: null },
          { device, offset: `0x${(disk.sizeBytes - 512).toString(16)}`, type: "gpt", uuid: null, label: null },
          { device, offset: "0x1fe", type: "PMBR", uuid: null, label: null },
        ]
      : disk.tableType === "dos"
        ? [{ device, offset: "0x1fe", type: "dos", uuid: null, label: null }]
        : [];
  const signatures =
    partition === undefined
      ? table
      : partition.fileSystem === null
        ? []
        : [{ device, offset: "0x3f000", type: partition.fileSystem, uuid: null, label: partition.label }];
  return signatures.length === 0 ? "" : `${JSON.stringify({ signatures }, null, 3)}\n`;
}
