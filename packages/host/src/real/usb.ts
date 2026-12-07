import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { UsbDeviceAbsent, UsbStateNotReached } from "../errors.ts";
import { usbFingerprint, type UsbDisk, type UsbPort, type UsbStatus } from "../ports/usb.ts";

export interface RealUsbPortOptions {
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

export class RealUsbPort implements UsbPort {
  private readonly devicesDirectory: string;
  private readonly driverDirectory: string;

  constructor({ sysfsRoot = "/sys" }: RealUsbPortOptions = {}) {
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
      disks.push({
        busId,
        vendor,
        product,
        serial: serial ?? "",
        bound: await entryExists(this.driverDirectory, busId),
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

  private async change(busId: string, target: "bound" | "unbound", action: "bind" | "unbind"): Promise<void> {
    const current = await this.status(busId);
    if (current === "absent") throw new UsbDeviceAbsent(busId);
    if (current === target) return;
    await writeFile(path.join(this.driverDirectory, action), busId);
    if ((await this.status(busId)) !== target) throw new UsbStateNotReached(busId, target);
  }
}
