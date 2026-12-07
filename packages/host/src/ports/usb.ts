export type UsbStatus = "bound" | "unbound" | "absent";

export interface UsbDisk {
  /** The sysfs name, such as `2-1.3`. */
  readonly busId: string;
  readonly vendor: string;
  readonly product: string;
  /** Empty when the device reports none. */
  readonly serial: string;
  readonly bound: boolean;
  /** Kernel names of the disks behind the device, such as `sdb`. Empty when unbound. */
  readonly blockDevices: readonly string[];
  /** Of the first block device. `null` when there is none. */
  readonly model: string | null;
  /** Of the first block device, in bytes. `null` when there is none. */
  readonly sizeBytes: number | null;
  /** `vendor:product:serial` (devices 0001). */
  readonly fingerprint: string;
}

/** A whole disk's kernel name, such as `sdb`: never a path, a partition or another kind of device. */
export const KERNEL_DISK_NAME = /^sd[a-z]+$/;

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
  /**
   * Sends one disk the ATA standby command, which stops its platters. `blockDevice` is a kernel name from `listDisks`,
   * such as `sdb`. Throws `InvalidBlockDevice` for any other name, before anything is run.
   */
  spinDown(blockDevice: string): Promise<void>;
}
