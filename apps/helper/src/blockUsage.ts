import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { KERNEL_DISK_NAME } from "@notlost/host";
import { errorCode } from "./errno.ts";
import { notFound } from "./failure.ts";
import { parseMountInfo } from "./mountinfo.ts";

export interface BlockUsageOptions {
  /** Default `/proc`. Tests point it at a tree of their own. */
  readonly procRoot?: string;
  /** Default `/sys`. */
  readonly sysRoot?: string;
}

export interface BlockDevice {
  /** The kernel name, such as `sdb` or `sdb1`. */
  readonly name: string;
  /** As `/sys/class/block/<name>/dev` gives it, such as `8:16`. */
  readonly majorMinor: string;
}

/** What uses a disk or its partitions, each by kernel name. Empty lists when nothing does. */
export interface DiskUse {
  readonly mounted: readonly string[];
  readonly inSwap: readonly string[];
  /** The devices with holders (LVM, md RAID, dm-crypt). */
  readonly held: readonly string[];
}

export function isDiskInUse(use: DiskUse): boolean {
  return use.mounted.length > 0 || use.inSwap.length > 0 || use.held.length > 0;
}

/** Reads from proc and sysfs whether a whole disk, or any partition of it, is in use (platform 0016). */
export class BlockUsage {
  private readonly procRoot: string;
  private readonly sysRoot: string;

  constructor({ procRoot = "/proc", sysRoot = "/sys" }: BlockUsageOptions = {}) {
    this.procRoot = procRoot;
    this.sysRoot = sysRoot;
  }

  /** The disk itself and then each of its partitions. `NotFound` when sysfs has no such disk. */
  async diskDevices(disk: string): Promise<BlockDevice[]> {
    // A name from `usb.listDisks()`, but checked anyway: it becomes a path.
    if (!KERNEL_DISK_NAME.test(disk)) throw notFound(`${disk} is not a disk.`);
    const diskDirectory = this.blockDirectory(disk);
    const diskMajorMinor = await readMajorMinor(diskDirectory).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") throw notFound(`Disk ${disk} is not present.`);
      throw error;
    });
    const devices: BlockDevice[] = [{ name: disk, majorMinor: diskMajorMinor }];
    for (const entry of (await readdir(diskDirectory)).toSorted()) {
      if (!entry.startsWith(disk) || !(await isPartition(path.join(diskDirectory, entry)))) continue;
      devices.push({ name: entry, majorMinor: await readMajorMinor(path.join(diskDirectory, entry)) });
    }
    return devices;
  }

  async diskUse(disk: string): Promise<DiskUse> {
    const devices = await this.diskDevices(disk);
    const [mountedNumbers, swapPaths] = await Promise.all([this.mountedMajorMinors(), this.swapPaths()]);
    const held: string[] = [];
    for (const device of devices) {
      if ((await this.holders(disk, device.name)).length > 0) held.push(device.name);
    }
    return {
      mounted: devices.filter((device) => mountedNumbers.has(device.majorMinor)).map((device) => device.name),
      inSwap: devices.filter((device) => swapPaths.has(`/dev/${device.name}`)).map((device) => device.name),
      held,
    };
  }

  private blockDirectory(name: string): string {
    return path.join(this.sysRoot, "class/block", name);
  }

  private async mountedMajorMinors(): Promise<Set<string>> {
    const entries = parseMountInfo(await readFile(path.join(this.procRoot, "self/mountinfo"), "utf8"));
    return new Set(entries.map((entry) => entry.majorMinor));
  }

  /** The paths `/proc/swaps` lists. The kernel prints a swap device by its resolved `/dev/<name>`. */
  private async swapPaths(): Promise<Set<string>> {
    const text = await readFile(path.join(this.procRoot, "swaps"), "utf8");
    const paths = text
      .split("\n")
      .slice(1)
      .map((line) => line.split(/\s+/, 1)[0] ?? "")
      .filter((filename) => filename !== "")
      .map((filename) => filename.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(Number.parseInt(octal, 8))));
    return new Set(paths);
  }

  /** A partition's directory sits inside its disk's in sysfs. */
  private async holders(disk: string, device: string): Promise<string[]> {
    const directory = device === disk ? this.blockDirectory(disk) : path.join(this.blockDirectory(disk), device);
    return readdir(path.join(directory, "holders")).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return [];
      throw error;
    });
  }
}

async function readMajorMinor(directory: string): Promise<string> {
  return (await readFile(path.join(directory, "dev"), "utf8")).trim();
}

async function isPartition(directory: string): Promise<boolean> {
  return readFile(path.join(directory, "partition"), "utf8").then(
    () => true,
    () => false,
  );
}
