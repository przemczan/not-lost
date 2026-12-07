import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsbStateNotReached } from "../src/errors.ts";
import { RealUsbPort } from "../src/real/usb.ts";
import { fixturesDirectory } from "./support/fixture.ts";

describe("real USB adapter on a recorded sysfs tree", () => {
  let sysfsRoot: string;
  let port: RealUsbPort;
  beforeEach(async () => {
    sysfsRoot = await mkdtemp(path.join(tmpdir(), "notlost-sysfs-"));
    await cp(path.join(fixturesDirectory, "sysfs"), sysfsRoot, { recursive: true });
    port = new RealUsbPort({ sysfsRoot });
  });
  afterEach(() => rm(sysfsRoot, { recursive: true, force: true }));

  it("lists only disks: no root hubs, interfaces, nested ports or devices without an identity", async () => {
    expect(await port.listDisks()).toEqual([
      {
        busId: "2-1",
        vendor: "0bc2",
        product: "2344",
        serial: "NAA1234",
        bound: true,
        fingerprint: "0bc2:2344:NAA1234",
        blockDevices: ["sdb"],
        model: "Elements 25A2",
        sizeBytes: 7814037168 * 512,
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

  it("reads status from the driver directory and the devices directory", async () => {
    expect(await Promise.all(["2-1", "2-3", "2-9"].map((busId) => port.status(busId)))).toEqual(["bound", "unbound", "absent"]);
  });

  it("writes the bus id to drivers/usb/bind, then fails when the device does not come up", async () => {
    await expect(port.bind("2-3")).rejects.toBeInstanceOf(UsbStateNotReached);
    expect(await readFile(path.join(sysfsRoot, "bus/usb/drivers/usb/bind"), "utf8")).toBe("2-3");
  });

  it("writes the bus id to drivers/usb/unbind, then fails when the device stays bound", async () => {
    await expect(port.unbind("2-1")).rejects.toBeInstanceOf(UsbStateNotReached);
    expect(await readFile(path.join(sysfsRoot, "bus/usb/drivers/usb/unbind"), "utf8")).toBe("2-1");
  });

  it("lists nothing when sysfs has no USB bus", async () => {
    expect(await new RealUsbPort({ sysfsRoot: path.join(sysfsRoot, "missing") }).listDisks()).toEqual([]);
  });
});
