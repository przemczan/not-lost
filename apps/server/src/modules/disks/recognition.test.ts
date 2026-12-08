import { describe, expect, it } from "vitest";
import { findDisk, memberOnDevice, type UsbDevice } from "./recognition.ts";

function device(busId: string, serial = "", overrides: Partial<UsbDevice> = {}): UsbDevice {
  return {
    busId,
    vendor: "0781",
    product: "5583",
    serial,
    bound: false,
    fingerprint: `0781:5583:${serial}`,
    blockDevices: [],
    model: null,
    sizeBytes: null,
    ...overrides,
  };
}

const withSerial = { usbVendor: "0781", usbProduct: "5583", usbSerial: "S1", usbPort: "2-1" };
const withoutSerial = { usbVendor: "0781", usbProduct: "5583", usbSerial: "", usbPort: "2-1" };

describe("findDisk", () => {
  it("finds a disk with a serial on a new port", () => {
    const result = findDisk(withSerial, [device("2-1", "OTHER"), device("3-4.2", "S1")]);

    expect(result).toMatchObject({ kind: "found", busId: "3-4.2" });
  });

  it("does not trust the stored port for a disk with a serial", () => {
    expect(findDisk(withSerial, [device("2-1", "OTHER")])).toEqual({ kind: "notFound" });
  });

  it("finds a disk without a serial by vendor, product and its last port", () => {
    const result = findDisk(withoutSerial, [device("2-1"), device("2-2")]);

    expect(result).toMatchObject({ kind: "found", busId: "2-1" });
  });

  it("asks when no candidate is at the last port, even if there is only one", () => {
    expect(findDisk(withoutSerial, [device("2-5")])).toMatchObject({ kind: "ambiguous", candidates: [{ busId: "2-5" }] });
    expect(findDisk(withoutSerial, [device("2-5"), device("2-6")])).toMatchObject({ kind: "ambiguous" });
  });

  it("is not found when no device has the vendor and product", () => {
    expect(findDisk(withoutSerial, [device("2-1", "", { vendor: "0bda" }), device("2-2", "S9")])).toEqual({ kind: "notFound" });
  });
});

describe("memberOnDevice", () => {
  const members = [
    { vdevGuid: "11", disk: "sdb", partitionUuid: "uuid-b1", partitionNumber: 1, wholeDisk: false },
    { vdevGuid: "12", disk: "sdc", partitionUuid: null, partitionNumber: null, wholeDisk: true },
  ];

  it("finds the pool member on one of the device's block devices", () => {
    expect(memberOnDevice(members, device("2-1", "S1", { blockDevices: ["sdc"] }))).toMatchObject({ vdevGuid: "12" });
    expect(memberOnDevice(members, device("2-1", "S1", { blockDevices: ["sdz"] }))).toBeUndefined();
  });
});
