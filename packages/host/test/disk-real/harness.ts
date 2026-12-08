import { mkdtemp, open, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DiskPreparationHarness } from "../../src/contract/diskPreparation.contract.ts";
import { MIB } from "../../src/ports/diskPreparation.ts";
import { RealDiskPreparationPort } from "../../src/real/diskPreparation.ts";
import { createCommandRunner, runChecked } from "../../src/real/runner.ts";

const LOOP_DEVICE = /^\/dev\/loop\d+$/;

/**
 * Loop devices on sparse files in a fresh directory, attached with `--partscan` so the kernel shows their partitions.
 * Cleanup detaches only the loop devices this harness attached, by the path losetup gave, and removes only its own
 * directory.
 */
export async function loopDeviceHarness(): Promise<DiskPreparationHarness> {
  const runner = createCommandRunner();
  const directory = await mkdtemp(path.join(tmpdir(), "notlost-disk-"));
  const attached: string[] = [];
  let counter = 0;
  const run = (...argv: string[]) => runChecked(runner, argv, { timeoutMs: 60_000 });

  async function attach(sizeBytes: number, bootSector?: Buffer): Promise<string> {
    const file = path.join(directory, `disk${++counter}.img`);
    // `truncate` opens the file for update, so it must exist first; growing it then leaves it sparse.
    await writeFile(file, "", { flag: "wx" });
    await truncate(file, sizeBytes);
    if (bootSector !== undefined) {
      const handle = await open(file, "r+");
      await handle.write(bootSector, 0, bootSector.length, 0);
      await handle.close();
    }
    const device = (await run("losetup", "--find", "--show", "--partscan", file)).stdout.trim();
    if (!LOOP_DEVICE.test(device)) throw new Error(`losetup attached ${JSON.stringify(device)}, not a loop device.`);
    attached.push(device);
    return device;
  }

  return {
    port: new RealDiskPreparationPort({ runner, allowLoopDevicesForTests: true }),
    acceptsLoopDevices: true,
    addBlankDisk: async (sizeBytes) => path.basename(await attach(sizeBytes)),
    async addUsedDisk(sizeBytes) {
      const device = await attach(sizeBytes);
      const firstMiB = Math.floor(sizeBytes / 4 / MIB);
      await run("sgdisk", `--new=1:0:+${firstMiB}M`, "--typecode=1:8300", "--new=2:0:0", "--typecode=2:8300", device);
      await run("udevadm", "settle");
      return path.basename(device);
    },
    async addDiskWithPartitions(sizeBytes, partitions) {
      const device = await attach(sizeBytes);
      // A loop device has 512-byte logical sectors.
      const created = partitions.flatMap(({ startBytes, sizeBytes: size }, index) => [
        `--new=${index + 1}:${startBytes / 512}:${(startBytes + size) / 512 - 1}`,
        `--typecode=${index + 1}:8300`,
      ]);
      await run("sgdisk", ...created, device);
      await run("udevadm", "settle");
      return path.basename(device);
    },
    // No tool here writes an MBR without a script on stdin, so its boot sector is written into the file before it's attached.
    addMbrDisk: async (sizeBytes) => path.basename(await attach(sizeBytes, mbrBootSector(sizeBytes))),
    // A loop device has no `usb-` link: udev names none for it.
    addDiskWithoutUsbLink: async (sizeBytes) => path.basename(await attach(sizeBytes)),
    usbLinkOf: () => null,
    async cleanup() {
      for (const device of attached) await runner.run(["losetup", "--detach", device], { timeoutMs: 60_000 });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** A DOS boot sector with one Linux partition, a quarter of the disk from sector 2048, and the 0x55AA signature. */
function mbrBootSector(sizeBytes: number): Buffer {
  const sector = Buffer.alloc(512);
  sector.writeUInt32LE(0x4e4f544c, 440);
  const entry = 446;
  sector.writeUInt8(0x83, entry + 4);
  sector.writeUInt32LE(2048, entry + 8);
  sector.writeUInt32LE(Math.floor(sizeBytes / 4 / MIB) * (MIB / 512), entry + 12);
  sector.writeUInt16LE(0xaa55, 510);
  return sector;
}
