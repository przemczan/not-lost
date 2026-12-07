import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidBlockDevice, UsbDeviceAbsent } from "../errors.ts";
import type { UsbPort } from "../ports/usb.ts";

export interface UsbHarnessDevice {
  busId: string;
  vendor: string;
  product: string;
  serial?: string;
  bound: boolean;
  /** Kernel names behind the device. The first one carries the model and size. */
  blockDevices?: readonly string[];
  model?: string;
  /** A multiple of 512. */
  sizeBytes?: number;
}

export interface UsbHarness {
  readonly port: UsbPort;
  addDevice(device: UsbHarnessDevice): Promise<void>;
  /** False when bind and unbind cannot take effect, such as writes into a temporary sysfs tree. */
  readonly canChangeState: boolean;
  cleanup(): Promise<void>;
}

export function describeUsbContract(name: string, makeHarness: () => Promise<UsbHarness>): void {
  describe(`UsbPort contract: ${name}`, () => {
    let harness: UsbHarness;
    beforeEach(async () => {
      harness = await makeHarness();
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    it("lists no disks when none is attached", async () => {
      expect(await harness.port.listDisks()).toEqual([]);
    });

    it("lists a disk with its identity, bound state and fingerprint", async () => {
      await harness.addDevice({
        busId: "2-1",
        vendor: "0bc2",
        product: "2344",
        serial: "NAA1234",
        bound: true,
        blockDevices: ["sdb"],
        model: "Elements 25A2",
        sizeBytes: 4_000_787_030_016,
      });
      await harness.addDevice({ busId: "2-3", vendor: "152d", product: "0578", bound: false });
      expect(await harness.port.listDisks()).toEqual([
        {
          busId: "2-1",
          vendor: "0bc2",
          product: "2344",
          serial: "NAA1234",
          bound: true,
          fingerprint: "0bc2:2344:NAA1234",
          blockDevices: ["sdb"],
          model: "Elements 25A2",
          sizeBytes: 4_000_787_030_016,
        },
        {
          busId: "2-3",
          vendor: "152d",
          product: "0578",
          serial: "",
          bound: false,
          fingerprint: "152d:0578:",
          blockDevices: [],
          model: null,
          sizeBytes: null,
        },
      ]);
    });

    it("reports bound, unbound and absent", async () => {
      await harness.addDevice({ busId: "2-1", vendor: "0bc2", product: "2344", bound: true });
      await harness.addDevice({ busId: "2-2", vendor: "0bc2", product: "2344", bound: false });
      expect(await harness.port.status("2-1")).toBe("bound");
      expect(await harness.port.status("2-2")).toBe("unbound");
      expect(await harness.port.status("2-9")).toBe("absent");
    });

    it("refuses to bind or unbind a device that is absent", async () => {
      await expect(harness.port.bind("2-9")).rejects.toBeInstanceOf(UsbDeviceAbsent);
      await expect(harness.port.unbind("2-9")).rejects.toBeInstanceOf(UsbDeviceAbsent);
    });

    it("spins a disk down by its kernel name", async () => {
      await harness.addDevice({ busId: "2-1", vendor: "0bc2", product: "2344", bound: true, blockDevices: ["sdb"] });
      await expect(harness.port.spinDown("sdb")).resolves.toBeUndefined();
    });

    it("refuses to spin down a path or anything but a whole disk's kernel name", async () => {
      for (const blockDevice of ["/dev/sdb", "sdb1", "../sdb", "usb2"]) {
        await expect(harness.port.spinDown(blockDevice)).rejects.toBeInstanceOf(InvalidBlockDevice);
      }
    });

    it("binds and unbinds, and leaves the state alone when it already matches", async ({ skip }) => {
      skip(!harness.canChangeState);
      await harness.addDevice({ busId: "2-1", vendor: "0bc2", product: "2344", bound: false });
      await harness.port.unbind("2-1");
      await harness.port.bind("2-1");
      expect(await harness.port.status("2-1")).toBe("bound");
      await harness.port.bind("2-1");
      await harness.port.unbind("2-1");
      expect(await harness.port.status("2-1")).toBe("unbound");
    });
  });
}
