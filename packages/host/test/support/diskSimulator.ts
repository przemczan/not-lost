import { randomUUID } from "node:crypto";
import type { CommandResult } from "../../src/real/runner.ts";
import { RecordingRunner } from "./recordingRunner.ts";

const MIB = 1024 * 1024;
const SECTOR = 512;

export interface SimulatedPartitionSeed {
  readonly sizeBytes: number;
  readonly typeGuid: string;
  /** Such as `zfs_member`. */
  readonly fileSystem?: string;
  readonly label?: string;
}

interface SimulatedPartition {
  readonly uuid: string;
  /** Lower case, as lsblk prints it. */
  readonly typeGuid: string;
  readonly sizeBytes: number;
  fileSystem: string | null;
  label: string | null;
}

interface SimulatedDisk {
  readonly sizeBytes: number;
  /** `null` for no GPT. Index `n - 1` is partition `n`. */
  partitions: SimulatedPartition[] | null;
}

/**
 * Disks behind a `RecordingRunner` that answer the commands `RealDiskPreparationPort` runs as util-linux, sgdisk and
 * udevadm would, in lsblk(8)'s and wipefs(8)'s `--json` formats. Anything else fails with exit 127, so an unexpected
 * command shows.
 */
export class DiskSimulator {
  readonly runner = new RecordingRunner().replyAlways((argv) => this.answer(argv));
  private readonly disks = new Map<string, SimulatedDisk>();

  addDisk(name: string, sizeBytes: number, partitions?: readonly SimulatedPartitionSeed[]): void {
    this.disks.set(name, {
      sizeBytes,
      partitions:
        partitions?.map(({ sizeBytes: size, typeGuid, fileSystem, label }) => ({
          uuid: randomUUID(),
          typeGuid: typeGuid.toLowerCase(),
          sizeBytes: size,
          fileSystem: fileSystem ?? null,
          label: label ?? null,
        })) ?? null,
    });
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

    if (command === "lsblk" && options === "--json --bytes -o NAME,PARTUUID,PARTTYPE,SIZE,FSTYPE,LABEL,PTTYPE" && partition === undefined) {
      return { stdout: lsblkJson(name, disk) };
    }
    if (command === "wipefs" && options === "--no-act --json") return { stdout: wipefsJson(device, disk, partition) };
    if (command === "wipefs" && options === "--all") {
      if (partition === undefined) disk.partitions = null;
      else {
        partition.fileSystem = null;
        partition.label = null;
      }
      return {};
    }
    if (command === "sgdisk" && options === "--zap-all" && partition === undefined) {
      disk.partitions = null;
      return {};
    }
    if (command === "sgdisk" && args[0] === "--clear" && partition === undefined) return this.writeTable(disk, args.slice(1, -1));
    return unexpected(argv);
  }

  private find(device: string): { disk: SimulatedDisk; name: string; partition?: SimulatedPartition } | undefined {
    const disk = this.disks.get(device);
    if (disk !== undefined) return { disk, name: device };
    for (const [name, candidate] of this.disks) {
      const index = candidate.partitions?.findIndex((_, i) => partitionName(name, i + 1) === device) ?? -1;
      const partition = candidate.partitions?.[index];
      if (partition !== undefined) return { disk: candidate, name, partition };
    }
    return undefined;
  }

  /** `--new=<n>:0:+<MiB>M` or `--new=<n>:0:0`, each followed by `--typecode=<n>:<GUID>`, from the first MiB on. */
  private writeTable(disk: SimulatedDisk, args: readonly string[]): Partial<CommandResult> {
    const partitions: SimulatedPartition[] = [];
    let start = MIB;
    const lastUsable = disk.sizeBytes - 34 * SECTOR;
    for (let index = 0; index < args.length; index += 2) {
      const number = index / 2 + 1;
      const size = new RegExp(`^--new=${number}:0:(?:\\+(\\d+)M|(0))$`).exec(args[index] ?? "");
      const type = new RegExp(`^--typecode=${number}:([0-9A-F-]{36})$`).exec(args[index + 1] ?? "");
      if (size === null || type?.[1] === undefined) return { exitCode: 1, stderr: `Unexpected sgdisk arguments: ${args.join(" ")}\n` };
      const sizeBytes = size[1] === undefined ? lastUsable - start : Number(size[1]) * MIB;
      if (sizeBytes <= 0 || start + sizeBytes > lastUsable) {
        return {
          exitCode: 4,
          stderr: `Could not create partition ${number} from ${start / SECTOR} to ${(start + sizeBytes) / SECTOR - 1}\n`,
        };
      }
      partitions.push({ uuid: randomUUID(), typeGuid: type[1].toLowerCase(), sizeBytes, fileSystem: null, label: null });
      start += sizeBytes;
    }
    disk.partitions = partitions;
    return { stdout: "Creating new GPT entries in memory.\nThe operation has completed successfully.\n" };
  }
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
    pttype: disk.partitions === null ? null : "gpt",
    ...(disk.partitions !== null && disk.partitions.length > 0
      ? {
          children: disk.partitions.map((partition, index) => ({
            name: partitionName(name, index + 1),
            partuuid: partition.uuid,
            parttype: partition.typeGuid,
            size: partition.sizeBytes,
            fstype: partition.fileSystem,
            label: partition.label,
            pttype: "gpt",
          })),
        }
      : {}),
  };
  return `${JSON.stringify({ blockdevices: [device] }, null, 3)}\n`;
}

/** wipefs prints nothing at all when it finds no signature. */
function wipefsJson(device: string, disk: SimulatedDisk, partition: SimulatedPartition | undefined): string {
  const signatures =
    partition === undefined
      ? disk.partitions === null
        ? []
        : [
            { device, offset: "0x200", type: "gpt", uuid: null, label: null },
            { device, offset: `0x${(disk.sizeBytes - SECTOR).toString(16)}`, type: "gpt", uuid: null, label: null },
            { device, offset: "0x1fe", type: "PMBR", uuid: null, label: null },
          ]
      : partition.fileSystem === null
        ? []
        : [{ device, offset: "0x3f000", type: partition.fileSystem, uuid: null, label: partition.label }];
  return signatures.length === 0 ? "" : `${JSON.stringify({ signatures }, null, 3)}\n`;
}
