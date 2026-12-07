import { UsbDeviceAbsent } from "../errors.ts";
import { usbFingerprint, type UsbDisk, type UsbPort, type UsbStatus } from "../ports/usb.ts";
import { FailureInjector } from "./failure.ts";

export type FakeUsbOperation = "listDisks" | "status" | "bind" | "unbind";

export interface FakeUsbDevice {
  readonly busId: string;
  readonly vendor: string;
  readonly product: string;
  readonly serial?: string;
  readonly bound?: boolean;
}

export class FakeUsbPort implements UsbPort {
  readonly failures = new FailureInjector();
  private readonly devices = new Map<string, UsbDisk>();

  addDevice({ busId, vendor, product, serial = "", bound = false }: FakeUsbDevice): void {
    this.devices.set(busId, { busId, vendor, product, serial, bound, fingerprint: usbFingerprint(vendor, product, serial) });
  }

  removeDevice(busId: string): void {
    this.devices.delete(busId);
  }

  async listDisks(): Promise<UsbDisk[]> {
    this.failures.check("listDisks");
    return [...this.devices.values()].toSorted((a, b) => a.busId.localeCompare(b.busId, "en", { numeric: true }));
  }

  async status(busId: string): Promise<UsbStatus> {
    this.failures.check("status");
    const device = this.devices.get(busId);
    return device === undefined ? "absent" : device.bound ? "bound" : "unbound";
  }

  async bind(busId: string): Promise<void> {
    return this.change("bind", busId, true);
  }

  async unbind(busId: string): Promise<void> {
    return this.change("unbind", busId, false);
  }

  private async change(operation: FakeUsbOperation, busId: string, bound: boolean): Promise<void> {
    this.failures.check(operation);
    const device = this.devices.get(busId);
    if (device === undefined) throw new UsbDeviceAbsent(busId);
    this.devices.set(busId, { ...device, bound });
    return;
  }
}
