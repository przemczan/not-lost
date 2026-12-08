import type { HelperResult, HostPoolMember } from "@notlost/contracts";

export type UsbDevice = HelperResult<"usb.list">["devices"][number];

/** What of a disk's row recognition needs. */
export interface DiskFingerprint {
  readonly usbVendor: string;
  readonly usbProduct: string;
  readonly usbSerial: string;
  readonly usbPort: string;
}

export type FindResult =
  | { readonly kind: "found"; readonly busId: string; readonly device: UsbDevice }
  | { readonly kind: "notFound" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly UsbDevice[] };

/**
 * Looks a disk up among the USB devices the host lists (devices 0001); the stored bus id is never enough alone.
 * - With a serial: the device with the same vendor, product and serial, wherever it is plugged in.
 * - Without: vendor and product, and the last port. Another port, or several devices at the port, is a question
 *   for the user, never a guess.
 */
export function findDisk(disk: DiskFingerprint, devices: readonly UsbDevice[]): FindResult {
  if (disk.usbSerial !== "") {
    const device = devices.find(
      (candidate) => candidate.vendor === disk.usbVendor && candidate.product === disk.usbProduct && candidate.serial === disk.usbSerial,
    );
    return device === undefined ? { kind: "notFound" } : { kind: "found", busId: device.busId, device };
  }
  const candidates = devices.filter(
    (candidate) => candidate.serial === "" && candidate.vendor === disk.usbVendor && candidate.product === disk.usbProduct,
  );
  if (candidates.length === 0) return { kind: "notFound" };
  const atPort = candidates.filter((candidate) => candidate.busId === disk.usbPort);
  const [only] = atPort;
  if (only !== undefined && atPort.length === 1) return { kind: "found", busId: only.busId, device: only };
  return { kind: "ambiguous", candidates };
}

/** Whether this device is the disk, for listing which USB disks are already added. */
export function isAddedDisk(disk: DiskFingerprint, device: UsbDevice): boolean {
  return findDisk(disk, [device]).kind === "found";
}

/**
 * The member of a pool listing that sits on this USB device: the leaf device whose disk is one of the device's block
 * devices (devices 0006). A Pool itself is recognised by its GUID, never its name.
 */
export function memberOnDevice(members: readonly HostPoolMember[], device: UsbDevice): HostPoolMember | undefined {
  return members.find((member) => device.blockDevices.includes(member.disk));
}
