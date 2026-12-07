import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { InvalidBlockDevice, UsbDeviceAbsent, UsbStateNotReached } from "../errors.ts";
import { KERNEL_DISK_NAME, usbFingerprint, type UsbDisk, type UsbPort, type UsbStatus } from "../ports/usb.ts";
import { runChecked, type CommandRunner } from "./runner.ts";
import { SPIN_DOWN_TIMEOUT_MS } from "./timeouts.ts";

export interface RealUsbPortOptions {
  readonly runner: CommandRunner;
  /** The sysfs mount. Tests point it at a temporary tree. */
  readonly sysfsRoot?: string;
}

// Root hubs (`usb2`), interfaces (`2-1:1.0`) and ports nested three hubs deep (`2-1.2.3.4`), as nas-sync skips them.
const NOT_A_DISK = /^usb\d|:|\..*\..*\./;

function isNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readTrimmed(file: string): Promise<string | null> {
  try {
    return (await readFile(file, "utf8")).trim();
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function entryExists(directory: string, name: string): Promise<boolean> {
  try {
    return (await readdir(directory)).includes(name);
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}

const SECTOR_BYTES = 512;

async function listDirectory(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if (isNotFound(error) || (error instanceof Error && "code" in error && error.code === "ENOTDIR")) return [];
    throw error;
  }
}

/** Walks `<busId>:*` (interface) / `host*` / `target*` / `<h:b:t:l>` / `block` / `<name>`, as the kernel lays out a SCSI disk behind USB storage. */
async function findBlockDevices(deviceDirectory: string, busId: string): Promise<string[]> {
  const found = new Set<string>();
  for (const iface of (await listDirectory(deviceDirectory)).filter((entry) => entry.startsWith(`${busId}:`))) {
    for (const host of (await listDirectory(path.join(deviceDirectory, iface))).filter((entry) => entry.startsWith("host"))) {
      const hostDirectory = path.join(deviceDirectory, iface, host);
      for (const target of (await listDirectory(hostDirectory)).filter((entry) => entry.startsWith("target"))) {
        const targetDirectory = path.join(hostDirectory, target);
        for (const lun of (await listDirectory(targetDirectory)).filter((entry) => /^\d+:\d+:\d+:\d+$/.test(entry))) {
          for (const name of await listDirectory(path.join(targetDirectory, lun, "block"))) found.add(name);
        }
      }
    }
  }
  return [...found].toSorted();
}

export class RealUsbPort implements UsbPort {
  private readonly devicesDirectory: string;
  private readonly driverDirectory: string;
  private readonly blockDirectory: string;
  private readonly runner: CommandRunner;

  constructor({ runner, sysfsRoot = "/sys" }: RealUsbPortOptions) {
    this.runner = runner;
    this.blockDirectory = path.join(sysfsRoot, "block");
    this.devicesDirectory = path.join(sysfsRoot, "bus/usb/devices");
    this.driverDirectory = path.join(sysfsRoot, "bus/usb/drivers/usb");
  }

  async listDisks(): Promise<UsbDisk[]> {
    const names = await readdir(this.devicesDirectory).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const disks: UsbDisk[] = [];
    for (const busId of names.filter((name) => !NOT_A_DISK.test(name)).toSorted(new Intl.Collator("en", { numeric: true }).compare)) {
      const base = path.join(this.devicesDirectory, busId);
      const [vendor, product, serial] = await Promise.all(
        ["idVendor", "idProduct", "serial"].map((file) => readTrimmed(path.join(base, file))),
      );
      if (!vendor || !product) continue;
      const blockDevices = await findBlockDevices(base, busId);
      const first = blockDevices[0];
      const model = first === undefined ? null : await readTrimmed(path.join(this.blockDirectory, first, "device/model"));
      const sectors = first === undefined ? null : await readTrimmed(path.join(this.blockDirectory, first, "size"));
      const sectorCount = sectors === null ? Number.NaN : Number(sectors);
      disks.push({
        busId,
        vendor,
        product,
        serial: serial ?? "",
        bound: await entryExists(this.driverDirectory, busId),
        blockDevices,
        model,
        sizeBytes: Number.isSafeInteger(sectorCount) ? sectorCount * SECTOR_BYTES : null,
        fingerprint: usbFingerprint(vendor, product, serial ?? ""),
      });
    }
    return disks;
  }

  async status(busId: string): Promise<UsbStatus> {
    if (await entryExists(this.driverDirectory, busId)) return "bound";
    return (await entryExists(this.devicesDirectory, busId)) ? "unbound" : "absent";
  }

  bind(busId: string): Promise<void> {
    return this.change(busId, "bound", "bind");
  }

  unbind(busId: string): Promise<void> {
    return this.change(busId, "unbound", "unbind");
  }

  async spinDown(blockDevice: string): Promise<void> {
    if (!KERNEL_DISK_NAME.test(blockDevice)) throw new InvalidBlockDevice(blockDevice);
    await runChecked(this.runner, ["hdparm", "-y", `/dev/${blockDevice}`], { timeoutMs: SPIN_DOWN_TIMEOUT_MS });
  }

  private async change(busId: string, target: "bound" | "unbound", action: "bind" | "unbind"): Promise<void> {
    const current = await this.status(busId);
    if (current === "absent") throw new UsbDeviceAbsent(busId);
    if (current === target) return;
    await writeFile(path.join(this.driverDirectory, action), busId);
    if ((await this.status(busId)) !== target) throw new UsbStateNotReached(busId, target);
  }
}
