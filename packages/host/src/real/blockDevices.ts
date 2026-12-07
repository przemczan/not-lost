import { realpath } from "node:fs/promises";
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
 * Resolves vdev names or paths from `zpool` output to the kernel names of their parent disks: a path or name is resolved
 * under `/dev`, then a partition (`sdb1`) to its disk (`sdb`) through `/sys/class/block`. What is not a block device under
 * `/dev`, such as a file-backed test vdev, is left out. Each disk appears once, in the order first seen.
 */
export async function resolveParentDisks(
  vdevs: readonly string[],
  { devRoot = "/dev", sysfsRoot = "/sys" }: BlockDeviceLocations = {},
): Promise<string[]> {
  const devReal = (await realpathOrNull(devRoot)) ?? devRoot;
  const disks = new Set<string>();
  for (const vdev of vdevs) {
    const candidates = path.isAbsolute(vdev) ? [vdev] : NAME_DIRECTORIES.map((directory) => path.join(devRoot, directory, vdev));
    for (const candidate of candidates) {
      const resolved = await realpathOrNull(candidate);
      if (resolved === null || path.dirname(resolved) !== devReal) continue;
      disks.add(await parentDisk(path.basename(resolved), sysfsRoot));
      break;
    }
  }
  return [...disks];
}

async function parentDisk(name: string, sysfsRoot: string): Promise<string> {
  const entry = await realpathOrNull(path.join(sysfsRoot, "class/block", name));
  if (entry === null) return name;
  // A partition lives inside its disk's directory: .../block/sdb/sdb1.
  const parent = path.basename(path.dirname(entry));
  return (await realpathOrNull(path.join(entry, "partition"))) !== null && parent !== "block" ? parent : name;
}
