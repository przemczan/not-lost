import { InvalidBlockDevice, UsbDeviceAbsent } from "../errors.ts";
import { KERNEL_DISK_NAME, usbFingerprint, type UsbDisk, type UsbPort, type UsbStatus } from "../ports/usb.ts";
import { FailureInjector } from "./failure.ts";

export type FakeUsbOperation = "listDisks" | "status" | "bind" | "unbind" | "spinDown";

export interface FakeUsbDevice {
  readonly busId: string;
  readonly vendor: string;
  readonly product: string;
  readonly serial?: string;
  readonly bound?: boolean;
  /** Kernel names. Default for a bound device: one name, `sdb`, `sdc` and so on in the order devices were added. Never shown while unbound. */
  readonly blockDevices?: readonly string[];
  /** Default `Fake Disk`. */
  readonly model?: string;
  /** Default 1 TB. */
  readonly sizeBytes?: number;
}

interface FakeUsbEntry {
  readonly disk: UsbDisk;
  readonly blockDevices: readonly string[];
  readonly model: string;
  readonly sizeBytes: number;
}

const DEFAULT_SIZE_BYTES = 1_000_000_000_000;

export class FakeUsbPort implements UsbPort {
  readonly failures = new FailureInjector();
  /** Kernel names sent a standby, in order. */
  readonly spunDown: string[] = [];
  private readonly devices = new Map<string, FakeUsbEntry>();
  private added = 0;

  addDevice({
    busId,
    vendor,
    product,
    serial = "",
    bound = false,
    blockDevices,
    model = "Fake Disk",
    sizeBytes = DEFAULT_SIZE_BYTES,
  }: FakeUsbDevice): void {
    const letter = String.fromCharCode("b".charCodeAt(0) + (this.added++ % 25));
    const disk: UsbDisk = {
      busId,
      vendor,
      product,
      serial,
      bound,
      fingerprint: usbFingerprint(vendor, product, serial),
      blockDevices: [],
      model: null,
      sizeBytes: null,
    };
    this.devices.set(busId, { disk, blockDevices: blockDevices ?? [`sd${letter}`], model, sizeBytes });
  }

  removeDevice(busId: string): void {
    this.devices.delete(busId);
  }

  async listDisks(): Promise<UsbDisk[]> {
    this.failures.check("listDisks");
    return [...this.devices.values()]
      .map(({ disk, blockDevices, model, sizeBytes }): UsbDisk => {
        const visible = disk.bound && blockDevices.length > 0;
        return {
          ...disk,
          blockDevices: disk.bound ? blockDevices : [],
          model: visible ? model : null,
          sizeBytes: visible ? sizeBytes : null,
        };
      })
      .toSorted((a, b) => a.busId.localeCompare(b.busId, "en", { numeric: true }));
  }

  async status(busId: string): Promise<UsbStatus> {
    this.failures.check("status");
    const device = this.devices.get(busId);
    return device === undefined ? "absent" : device.disk.bound ? "bound" : "unbound";
  }

  async bind(busId: string): Promise<void> {
    return this.change("bind", busId, true);
  }

  async unbind(busId: string): Promise<void> {
    return this.change("unbind", busId, false);
  }

  async spinDown(blockDevice: string): Promise<void> {
    if (!KERNEL_DISK_NAME.test(blockDevice)) throw new InvalidBlockDevice(blockDevice);
    this.failures.check("spinDown");
    this.spunDown.push(blockDevice);
  }

  private async change(operation: FakeUsbOperation, busId: string, bound: boolean): Promise<void> {
    this.failures.check(operation);
    const device = this.devices.get(busId);
    if (device === undefined) throw new UsbDeviceAbsent(busId);
    this.devices.set(busId, { ...device, disk: { ...device.disk, bound } });
    return;
  }
}
