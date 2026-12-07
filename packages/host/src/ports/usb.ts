export type UsbStatus = "bound" | "unbound" | "absent";

export interface UsbDisk {
  /** The sysfs name, such as `2-1.3`. */
  readonly busId: string;
  readonly vendor: string;
  readonly product: string;
  /** Empty when the device reports none. */
  readonly serial: string;
  readonly bound: boolean;
  /** `vendor:product:serial` (devices 0001). */
  readonly fingerprint: string;
}

export function usbFingerprint(vendor: string, product: string, serial: string): string {
  return `${vendor}:${product}:${serial}`;
}

export interface UsbPort {
  /** Devices that can be disks: no root hubs, interfaces or nested ports. */
  listDisks(): Promise<UsbDisk[]>;
  status(busId: string): Promise<UsbStatus>;
  /** Idempotent. Throws `UsbDeviceAbsent`, or `UsbStateNotReached` when the device is not bound afterwards. */
  bind(busId: string): Promise<void>;
  /** Idempotent. Throws `UsbDeviceAbsent`, or `UsbStateNotReached` when the device is still bound afterwards. */
  unbind(busId: string): Promise<void>;
}
