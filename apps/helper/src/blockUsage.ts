import { readdir, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { KERNEL_DISK_NAME } from "@notlost/host";
import { errorCode } from "./errno.ts";
import { notFound } from "./failure.ts";
import { parseMountInfo, type MountEntry } from "./mountinfo.ts";

export interface BlockUsageOptions {
  /** Default `/proc`. Tests point it at a tree of their own. */
  readonly procRoot?: string;
  /** Default `/sys`. */
  readonly sysRoot?: string;
  /** Default `/dev`, where `zvol/<pool>/<name>` links to a zvol's device. */
  readonly devRoot?: string;
}

/** A zvol's kernel device, such as `zd16`; its partitions are `zd16p1` and on. */
const ZVOL_DEVICE_NAME = /^zd\d+$/;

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
  private readonly devRoot: string;

  constructor({ procRoot = "/proc", sysRoot = "/sys", devRoot = "/dev" }: BlockUsageOptions = {}) {
    this.procRoot = procRoot;
    this.sysRoot = sysRoot;
    this.devRoot = devRoot;
  }

  /** The disk itself and then each of its partitions. `NotFound` when sysfs has no such disk. */
  async diskDevices(disk: string): Promise<BlockDevice[]> {
    // A name from `usb.listDisks()`, but checked anyway: it becomes a path.
    if (!KERNEL_DISK_NAME.test(disk)) throw notFound(`${disk} is not a disk.`);
    return this.devicesUnder(disk).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") throw notFound(`Disk ${disk} is not present.`);
      throw error;
    });
  }

  /** The block device and its partitions, as sysfs lists them. Rejects with `ENOENT` when sysfs has no such device. */
  private async devicesUnder(disk: string): Promise<BlockDevice[]> {
    const diskDirectory = this.blockDirectory(disk);
    const devices: BlockDevice[] = [{ name: disk, majorMinor: await readMajorMinor(diskDirectory) }];
    for (const entry of (await readdir(diskDirectory)).toSorted()) {
      if (!entry.startsWith(disk) || !(await isPartition(path.join(diskDirectory, entry)))) continue;
      devices.push({ name: entry, majorMinor: await readMajorMinor(path.join(diskDirectory, entry)) });
    }
    return devices;
  }

  async diskUse(disk: string): Promise<DiskUse> {
    return this.devicesUse(disk, await this.diskDevices(disk));
  }

  /**
   * What uses a zvol's device or its partitions, the device found through the `/dev/zvol/<name>` link udev makes.
   * Null when there is no link, as for a zvol with no device (`volmode=none`): nothing can use it.
   */
  async zvolUse(zvol: string): Promise<DiskUse | null> {
    const link = await readlink(path.join(this.devRoot, "zvol", ...zvol.split("/"))).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    if (link === null) return null;
    const device = path.basename(link);
    if (!ZVOL_DEVICE_NAME.test(device)) throw notFound(`Zvol ${zvol} has no zvol device.`);
    const devices = await this.devicesUnder(device).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    return devices === null ? null : this.devicesUse(device, devices);
  }

  /** Every entry of `/proc/self/mountinfo`. */
  async mounts(): Promise<MountEntry[]> {
    return parseMountInfo(await readFile(path.join(this.procRoot, "self/mountinfo"), "utf8"));
  }

  private async devicesUse(disk: string, devices: readonly BlockDevice[]): Promise<DiskUse> {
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
    return new Set((await this.mounts()).map((entry) => entry.majorMinor));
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
