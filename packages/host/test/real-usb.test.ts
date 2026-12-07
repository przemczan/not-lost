import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandFailed, InvalidBlockDevice, UsbStateNotReached } from "../src/errors.ts";
import { RealUsbPort } from "../src/real/usb.ts";
import { SPIN_DOWN_TIMEOUT_MS } from "../src/real/timeouts.ts";
import { fixturesDirectory } from "./support/fixture.ts";
import { RecordingRunner } from "./support/recordingRunner.ts";

// Linux names USB interfaces and SCSI addresses with ":", which Windows can't check out, so these
// entries of the recorded tree are written here instead of being committed.
const colonNamedEntries = {
  "bus/usb/devices/2-1:1.0/bInterfaceClass": "08\n",
  "bus/usb/devices/2-1/2-1:1.0/host6/target6:0:0/6:0:0:0/block/sdb/dev": "8:16\n",
};
const canNameWithColons = process.platform !== "win32";

async function writeColonNamedEntries(sysfsRoot: string): Promise<void> {
  for (const [entry, content] of Object.entries(colonNamedEntries)) {
    const file = path.join(sysfsRoot, entry);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
  }
}

describe("real USB adapter on a recorded sysfs tree", () => {
  let sysfsRoot: string;
  let port: RealUsbPort;
  let runner: RecordingRunner;
  beforeEach(async () => {
    runner = new RecordingRunner();
    sysfsRoot = await mkdtemp(path.join(tmpdir(), "notlost-sysfs-"));
    await cp(path.join(fixturesDirectory, "sysfs"), sysfsRoot, { recursive: true });
    if (canNameWithColons) await writeColonNamedEntries(sysfsRoot);
    port = new RealUsbPort({ runner, sysfsRoot });
  });
  afterEach(() => rm(sysfsRoot, { recursive: true, force: true }));

  it.skipIf(!canNameWithColons)("lists only disks: no root hubs, interfaces, nested ports or devices without an identity", async () => {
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

  it("spins a disk down with hdparm -y on its own device node", async () => {
    await port.spinDown("sdb");
    expect(runner.calls).toEqual([{ argv: ["hdparm", "-y", "/dev/sdb"], options: { timeoutMs: SPIN_DOWN_TIMEOUT_MS } }]);
  });

  it("fails the spin-down when hdparm does", async () => {
    runner.reply({ exitCode: 5, stderr: "SG_IO: bad/missing sense data" });
    await expect(port.spinDown("sdb")).rejects.toBeInstanceOf(CommandFailed);
  });

  it("refuses to spin down anything but a whole disk's kernel name, without running anything", async () => {
    for (const name of ["/dev/sdb", "sdb1", "../sda", "nvme0n1", "sd", "sdb "]) {
      await expect(port.spinDown(name)).rejects.toBeInstanceOf(InvalidBlockDevice);
    }
    expect(runner.calls).toEqual([]);
  });

  it("lists nothing when sysfs has no USB bus", async () => {
    expect(await new RealUsbPort({ runner, sysfsRoot: path.join(sysfsRoot, "missing") }).listDisks()).toEqual([]);
  });
});
