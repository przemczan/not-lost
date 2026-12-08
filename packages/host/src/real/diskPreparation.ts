import { CommandFailed, DiskPreparationFailed, InvalidBlockDevice } from "../errors.ts";
import {
  MIB,
  fixedPartitionBytes,
  isEmptyLayout,
  newPartitionsProblem,
  partitionChanges,
  planPartitionInFreeSpace,
  usablePartitionBytes,
  type DiskLayout,
  type DiskPreparationPort,
  type NewPartition,
  type NewPartitionInFreeSpace,
  type Partition,
} from "../ports/diskPreparation.ts";
import { isDeviceRef, type DeviceRef } from "../ports/fileSystem.ts";
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { usbByIdLinkOf, type BlockDeviceLocations } from "./blockDevices.ts";
import { LSBLK_COLUMNS, parseLsblkLayout, parseWipefsSignatures, type ParsedLsblkLayout } from "./parse/diskLayout.ts";
import { runChecked, type CommandRunner } from "./runner.ts";
import { DISK_READ_TIMEOUT_MS, DISK_WRITE_TIMEOUT_MS, UDEV_SETTLE_TIMEOUT_MS } from "./timeouts.ts";

export interface RealDiskPreparationPortOptions {
  readonly runner: CommandRunner;
  /**
   * Also accepts `loop<n>`, for the opt-in loop-device tests only. `createRealHost` never sets it: on the NAS a disk
   * is always a USB disk's `sd` name.
   */
  readonly allowLoopDevicesForTests?: boolean;
  /** Where `wholeDiskRef` looks for a disk's `/dev/disk/by-id/` links. Tests point it at a temporary tree. */
  readonly blockDevices?: BlockDeviceLocations;
}

const LOOP_DEVICE_NAME = /^loop\d+$/;

/**
 * `DiskPreparationPort` on util-linux (`lsblk`, `wipefs`), `sgdisk` and `udevadm`. Every command is an argv, with no
 * shell and no stdin, and none is ever forced: a disk the kernel still uses makes the command fail.
 */
export class RealDiskPreparationPort implements DiskPreparationPort {
  private readonly runner: CommandRunner;
  private readonly allowLoopDevices: boolean;
  private readonly blockDevices: BlockDeviceLocations;

  constructor({ runner, allowLoopDevicesForTests = false, blockDevices = {} }: RealDiskPreparationPortOptions) {
    this.runner = runner;
    this.allowLoopDevices = allowLoopDevicesForTests;
    this.blockDevices = blockDevices;
  }

  async readLayout(disk: string): Promise<DiskLayout> {
    this.assertDiskName(disk);
    const { partitions, ...layout } = await this.readTable(disk);
    const signatures = [];
    for (const device of [disk, ...partitions.map((partition) => partition.device)]) {
      const output = await this.run(disk, ["wipefs", "--no-act", "--json", `/dev/${device}`], DISK_READ_TIMEOUT_MS);
      signatures.push(...parseOutput(disk, () => parseWipefsSignatures(output, device)));
    }
    return { ...layout, partitions: partitions.map(({ device: _device, ...partition }) => partition), signatures };
  }

  async wipe(disk: string): Promise<void> {
    this.assertDiskName(disk);
    const { partitions } = await this.readTable(disk);
    // Each partition first: once the table is gone, their signatures can no longer be reached by name.
    for (const { device } of partitions) await this.run(disk, ["wipefs", "--all", `/dev/${device}`], DISK_WRITE_TIMEOUT_MS);
    await this.run(disk, ["wipefs", "--all", `/dev/${disk}`], DISK_WRITE_TIMEOUT_MS);
    // Both GPT copies and the protective MBR, which wipefs may leave when the backup header is unreadable.
    await this.run(disk, ["sgdisk", "--zap-all", `/dev/${disk}`], DISK_WRITE_TIMEOUT_MS);
    await this.settle(disk);
    const left = await this.readLayout(disk);
    if (!isEmptyLayout(left)) {
      const what = [
        ...left.partitions.map((partition) => `partition ${partition.number}`),
        ...left.signatures.map((s) => `${s.type} on ${s.device}`),
      ];
      throw new DiskPreparationFailed(
        disk,
        "wipe-incomplete",
        `${disk} still has ${what.join(", ") || "a partition table"} after the wipe.`,
      );
    }
  }

  async writePartitionTable(disk: string, partitions: readonly NewPartition[]): Promise<Partition[]> {
    this.assertDiskName(disk);
    const problem = newPartitionsProblem(partitions);
    if (problem !== null) throw new DiskPreparationFailed(disk, "invalid-partitions", problem);
    const layout = await this.readLayout(disk);
    if (!isEmptyLayout(layout)) {
      throw new DiskPreparationFailed(disk, "not-empty", `${disk} already has a partition table or a signature: wipe it first.`);
    }
    const needed = fixedPartitionBytes(partitions) + (partitions.at(-1)?.sizeBytes === "rest" ? MIB : 0);
    if (needed > usablePartitionBytes(layout.sizeBytes)) {
      throw new DiskPreparationFailed(
        disk,
        "invalid-partitions",
        `The partitions need ${needed} bytes; ${disk} has room for ${usablePartitionBytes(layout.sizeBytes)}.`,
      );
    }

    await this.run(disk, ["sgdisk", "--clear", ...sgdiskPartitionArguments(partitions), `/dev/${disk}`], DISK_WRITE_TIMEOUT_MS);
    await this.settle(disk);
    const written = (await this.readTable(disk)).partitions.map(({ device: _device, ...partition }) => partition);
    const complete = partitions.every((_, index) => written.some((partition) => partition.number === index + 1 && partition.uuid !== ""));
    if (written.length !== partitions.length || !complete) {
      throw new DiskPreparationFailed(
        disk,
        "command-failed",
        `${disk} shows ${written.length} partitions after writing ${partitions.length}.`,
      );
    }
    return written;
  }

  async addPartition(disk: string, asked: NewPartitionInFreeSpace): Promise<Partition> {
    this.assertDiskName(disk);
    const before = await this.readLayout(disk);
    const planned = planPartitionInFreeSpace(before, asked);
    if (typeof planned === "string") throw new DiskPreparationFailed(disk, "invalid-partitions", `${disk}: ${planned}`);
    const { number, startBytes, sizeBytes } = planned;
    // sgdisk counts in the disk's logical sectors; both ends are whole MiB, so whole sectors too.
    const sector = before.logicalSectorBytes;
    const first = startBytes / sector;
    const last = (startBytes + sizeBytes) / sector - 1;
    const typeGuid = asked.typeGuid.toUpperCase();
    // Never `--clear` (a new table) and never `--force`: the kernel's exclusive open still refuses a disk in use.
    await this.run(
      disk,
      ["sgdisk", `--new=${number}:${first}:${last}`, `--typecode=${number}:${typeGuid}`, `/dev/${disk}`],
      DISK_WRITE_TIMEOUT_MS,
    );
    await this.settle(disk);
    const after = (await this.readTable(disk)).partitions.map(({ device: _device, ...partition }) => partition);
    const changes = partitionChanges(before.partitions, after, { number, startBytes, sizeBytes });
    if (changes.length > 0)
      throw new DiskPreparationFailed(disk, "layout-changed", `${disk} after writing partition ${number}: ${changes.join("; ")}.`);
    const added = after.find((partition) => partition.number === number);
    if (added === undefined) throw new DiskPreparationFailed(disk, "layout-changed", `${disk} shows no partition ${number}.`);
    return added;
  }

  /** Reads the `/dev/disk/by-id/` links udev made, runs nothing. */
  async wholeDiskRef(disk: string): Promise<DeviceRef> {
    this.assertDiskName(disk);
    const link = await usbByIdLinkOf(disk, this.blockDevices);
    const ref = link === null ? null : `/dev/disk/by-id/${link}`;
    if (ref === null || !isDeviceRef(ref)) {
      throw new DiskPreparationFailed(disk, "not-found", `No /dev/disk/by-id/usb- link resolves to ${disk}.`);
    }
    return ref;
  }

  private assertDiskName(disk: string): void {
    if (KERNEL_DISK_NAME.test(disk) || (this.allowLoopDevices && LOOP_DEVICE_NAME.test(disk))) return;
    throw new InvalidBlockDevice(disk);
  }

  private async readTable(disk: string): Promise<ParsedLsblkLayout> {
    const output = await this.run(disk, ["lsblk", "--json", "--bytes", "-o", LSBLK_COLUMNS, `/dev/${disk}`], DISK_READ_TIMEOUT_MS);
    return parseOutput(disk, () => parseLsblkLayout(output, disk));
  }

  /** Waits for udev to finish the events the change made, so `/dev/disk/by-partuuid/` and lsblk show the new table. */
  private async settle(disk: string): Promise<void> {
    await this.run(disk, ["udevadm", "settle"], UDEV_SETTLE_TIMEOUT_MS);
  }

  private async run(disk: string, argv: readonly string[], timeoutMs: number): Promise<string> {
    try {
      return (await runChecked(this.runner, argv, { timeoutMs })).stdout;
    } catch (error) {
      if (!(error instanceof CommandFailed)) throw error;
      const message = error.stderr.trim() || error.message;
      const reason = /not a block device|No such file or directory|does not exist/i.test(error.stderr) ? "not-found" : "command-failed";
      throw new DiskPreparationFailed(disk, reason, message, { cause: error });
    }
  }
}

/** Output the adapter cannot read is a `command-failed`, like a command that failed. */
function parseOutput<T>(disk: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new DiskPreparationFailed(disk, "command-failed", error instanceof Error ? error.message : String(error), { cause: error });
  }
}

/**
 * `--new=<n>:0:+<MiB>M` for each partition, `--new=<n>:0:0` for the rest, each with its `--typecode`. A start of `0`
 * is sgdisk's next free sector on its default 1 MiB alignment.
 */
export function sgdiskPartitionArguments(partitions: readonly NewPartition[]): string[] {
  return partitions.flatMap(({ sizeBytes, typeGuid }, index) => {
    const number = index + 1;
    const end = sizeBytes === "rest" ? "0" : `+${sizeBytes / MIB}M`;
    return [`--new=${number}:0:${end}`, `--typecode=${number}:${typeGuid.toUpperCase()}`];
  });
}
