import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BlockUsageOptions } from "../blockUsage.ts";

export interface BlockTreeDevice {
  readonly name: string;
  readonly majorMinor: string;
  readonly holders?: readonly string[];
}

export interface BlockTreeDisk extends BlockTreeDevice {
  readonly partitions?: readonly BlockTreeDevice[];
}

export interface BlockTreeMount {
  readonly majorMinor: string;
  readonly mountPoint: string;
  readonly source: string;
  readonly fileSystemType?: string;
}

export interface BlockTreeSeed {
  readonly disks: readonly BlockTreeDisk[];
  readonly mounts?: readonly BlockTreeMount[];
  /** Swap devices as `/proc/swaps` names them, such as `/dev/sdb2`. */
  readonly swaps?: readonly string[];
  /** Zvol devices, each with the `/dev/zvol/<name>` link to it, such as `tank/vm` to `zd0`. */
  readonly zvols?: readonly BlockTreeZvol[];
}

export interface BlockTreeZvol {
  /** The zvol's full name. */
  readonly zvol: string;
  /** Its device, named `zd<n>`, with partitions `zd<n>p<m>`. */
  readonly device: BlockTreeDisk;
}

const SWAPS_HEADER = "Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority";

/** Writes a proc, a sysfs and a dev tree under `root`, laid out as the kernel's, and answers the roots `BlockUsage` takes. */
export function writeBlockTree(root: string, { disks, mounts = [], swaps = [], zvols = [] }: BlockTreeSeed): Required<BlockUsageOptions> {
  const procRoot = join(root, "proc");
  const sysRoot = join(root, "sys");
  const devRoot = join(root, "dev");
  mkdirSync(join(procRoot, "self"), { recursive: true });
  mkdirSync(join(devRoot, "zvol"), { recursive: true });
  const mountLines = [
    "22 1 0:21 / / rw,relatime shared:1 - ext4 /dev/root rw",
    ...mounts.map(
      ({ majorMinor, mountPoint, source, fileSystemType = "ext4" }, index) =>
        `${100 + index} 22 ${majorMinor} / ${mountPoint} rw,relatime shared:${10 + index} - ${fileSystemType} ${source} rw`,
    ),
  ];
  writeFileSync(join(procRoot, "self/mountinfo"), `${mountLines.join("\n")}\n`);
  const swapLines = swaps.map((path) => `${path}\t\t\t\tpartition\t1048572\t\t0\t\t-2`);
  writeFileSync(join(procRoot, "swaps"), `${[SWAPS_HEADER, ...swapLines].join("\n")}\n`);
  for (const disk of [...disks, ...zvols.map(({ device }) => device)]) {
    const diskDirectory = join(sysRoot, "class/block", disk.name);
    writeDevice(diskDirectory, disk);
    for (const partition of disk.partitions ?? []) {
      writeDevice(join(diskDirectory, partition.name), partition);
      writeFileSync(join(diskDirectory, partition.name, "partition"), "1\n");
    }
  }
  for (const { zvol, device } of zvols) {
    const parts = zvol.split("/");
    const linkDirectory = join(devRoot, "zvol", ...parts.slice(0, -1));
    mkdirSync(linkDirectory, { recursive: true });
    // As udev makes it: relative, up to /dev.
    symlinkSync(`${"../".repeat(parts.length)}${device.name}`, join(linkDirectory, parts.at(-1) ?? zvol));
  }
  return { procRoot, sysRoot, devRoot };
}

function writeDevice(directory: string, { majorMinor, holders = [] }: BlockTreeDevice): void {
  mkdirSync(join(directory, "holders"), { recursive: true });
  writeFileSync(join(directory, "dev"), `${majorMinor}\n`);
  for (const holder of holders) mkdirSync(join(directory, "holders", holder));
}
