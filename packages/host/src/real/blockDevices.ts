import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

export interface BlockDeviceLocations {
  /** Default `/dev`. */
  readonly devRoot?: string;
  /** Default `/sys`. */
  readonly sysfsRoot?: string;
}

const NAME_DIRECTORIES = ["", "disk/by-id", "disk/by-path", "disk/by-partuuid", "disk/by-uuid"];

async function realpathOrNull(file: string): Promise<string | null> {
  try {
    return await realpath(file);
  } catch {
    return null;
  }
}

/**
 * The kernel name (`sdb1`) of the block device a vdev name or path from `zpool` output stands for: a path or name is
 * resolved under `/dev`. Null for what is not a block device under `/dev`, such as a file-backed test vdev.
 */
export async function resolveBlockDevice(vdev: string, { devRoot = "/dev" }: BlockDeviceLocations = {}): Promise<string | null> {
  const devReal = (await realpathOrNull(devRoot)) ?? devRoot;
  const candidates = path.isAbsolute(vdev) ? [vdev] : NAME_DIRECTORIES.map((directory) => path.join(devRoot, directory, vdev));
  for (const candidate of candidates) {
    const resolved = await realpathOrNull(candidate);
    if (resolved !== null && path.dirname(resolved) === devReal) return path.basename(resolved);
  }
  return null;
}

/**
 * Resolves vdev names or paths from `zpool` output to the kernel names of their parent disks: a path or name is resolved
 * under `/dev`, then a partition (`sdb1`) to its disk (`sdb`) through `/sys/class/block`. What is not a block device under
 * `/dev`, such as a file-backed test vdev, is left out. Each disk appears once, in the order first seen.
 */
export async function resolveParentDisks(vdevs: readonly string[], locations: BlockDeviceLocations = {}): Promise<string[]> {
  const disks = new Set<string>();
  for (const vdev of vdevs) {
    const name = await resolveBlockDevice(vdev, locations);
    if (name !== null) disks.add(await parentDisk(name, locations));
  }
  return [...disks];
}

/** Whether a kernel name is a partition (`sdb1`), from `/sys/class/block/<name>/partition`. */
export async function isPartition(name: string, { sysfsRoot = "/sys" }: BlockDeviceLocations = {}): Promise<boolean> {
  const entry = await realpathOrNull(path.join(sysfsRoot, "class/block", name));
  return entry !== null && (await realpathOrNull(path.join(entry, "partition"))) !== null;
}

/** A partition's number on its disk (`2` for `sdb2`), from `/sys/class/block/<name>/partition`; null when it is no partition. */
export async function partitionNumberOf(name: string, { sysfsRoot = "/sys" }: BlockDeviceLocations = {}): Promise<number | null> {
  const text = await readFile(path.join(sysfsRoot, "class/block", name, "partition"), "utf8").catch(() => null);
  const number = text === null ? Number.NaN : Number.parseInt(text.trim(), 10);
  return Number.isInteger(number) && number > 0 ? number : null;
}

/** The disk (`sdb`) of a partition (`sdb1`), or the name itself when it is not a partition. */
export async function parentDisk(name: string, { sysfsRoot = "/sys" }: BlockDeviceLocations = {}): Promise<string> {
  const entry = await realpathOrNull(path.join(sysfsRoot, "class/block", name));
  if (entry === null) return name;
  // A partition lives inside its disk's directory: .../block/sdb/sdb1.
  const parent = path.basename(path.dirname(entry));
  return (await realpathOrNull(path.join(entry, "partition"))) !== null && parent !== "block" ? parent : name;
}

/** The kernel names of a disk's partitions, from the directories of `/sys/class/block/<disk>` holding a `partition` file. */
export async function partitionsOf(disk: string, { sysfsRoot = "/sys" }: BlockDeviceLocations = {}): Promise<string[]> {
  const entry = await realpathOrNull(path.join(sysfsRoot, "class/block", disk));
  if (entry === null) return [];
  const names = await readdir(entry).catch(() => []);
  const partitions: string[] = [];
  for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
    if (name.startsWith(disk) && (await realpathOrNull(path.join(entry, name, "partition"))) !== null) partitions.push(name);
  }
  return partitions;
}

/**
 * A partition's GPT unique id (`PARTUUID`), lower case, from the `/dev/disk/by-partuuid/` link that resolves to it, as
 * udev names it. Null when no link does, such as for a whole disk.
 */
export async function partitionUuidOf(name: string, { devRoot = "/dev" }: BlockDeviceLocations = {}): Promise<string | null> {
  const target = await realpathOrNull(path.join(devRoot, name));
  if (target === null) return null;
  const directory = path.join(devRoot, "disk/by-partuuid");
  for (const link of (await readdir(directory).catch(() => [])).toSorted((a, b) => a.localeCompare(b))) {
    if ((await realpathOrNull(path.join(directory, link))) === target) return link.toLowerCase();
  }
  return null;
}

/**
 * The name of the `/dev/disk/by-id/usb-…` link that resolves to the whole disk `disk` (`sdb`), as udev names it for a
 * disk behind a USB bridge; the first by name when there are several. Null when none does, such as for a disk not
 * behind USB or a partition's `-part1` link, which resolves to the partition.
 */
export async function usbByIdLinkOf(disk: string, { devRoot = "/dev" }: BlockDeviceLocations = {}): Promise<string | null> {
  const target = await realpathOrNull(path.join(devRoot, disk));
  if (target === null) return null;
  const directory = path.join(devRoot, "disk/by-id");
  const links = (await readdir(directory).catch(() => [])).filter((link) => link.startsWith("usb-"));
  for (const link of links.toSorted((a, b) => a.localeCompare(b))) {
    if ((await realpathOrNull(path.join(directory, link))) === target) return link;
  }
  return null;
}
