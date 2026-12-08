import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperFailure } from "../failure.ts";
import { createTestHost, type TestHost } from "../testing/context.ts";
import { usbHandlers } from "./usb.ts";

const call = { signal: new AbortController().signal };

let directory: string;
let host: TestHost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-usb-"));
  host = createTestHost({ tmpDir: directory });
  host.fakes.usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "A1" });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const handlers = () => usbHandlers(host.context);

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HelperFailure) return error.code;
    throw error;
  }
  return "none";
}

describe("usb.list and usb.status", () => {
  it("lists what the host reports", async () => {
    const { devices } = await handlers()["usb.list"]({}, call);
    expect(devices.map((device) => device.busId)).toEqual(["2-1"]);
    expect(helperOperations["usb.list"].result.safeParse({ devices }).success).toBe(true);
  });

  it("answers the status of a listed device", async () => {
    expect(await handlers()["usb.status"]({ busId: "2-1" }, call)).toEqual({ status: "unbound" });
  });

  it("refuses an unlisted bus id with NotFound", async () => {
    expect(await codeOf(handlers()["usb.status"]({ busId: "9-9" }, call))).toBe("NotFound");
  });
});

describe("usb.bind", () => {
  it("refuses an unlisted device", async () => {
    expect(await codeOf(handlers()["usb.bind"]({ busId: "9-9" }, call))).toBe("NotFound");
  });

  it("binds an unknown but listed device and remembers it", async () => {
    expect(await handlers()["usb.bind"]({ busId: "2-1" }, call)).toEqual({});
    expect(await host.fakes.usb.status("2-1")).toBe("bound");
    expect(host.context.guard.isKnownFingerprint("0781:5583:A1")).toBe(true);
  });

  it("rejects a bus id with option syntax in the contract schema", () => {
    for (const busId of ["-1", "2-1; reboot", "$(reboot)", "2-1\0"]) {
      expect(helperOperations["usb.bind"].arguments.safeParse({ busId }).success).toBe(false);
    }
  });

  it("answers Busy for a second bind on the same device while the first runs", async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const realBind = host.fakes.usb.bind.bind(host.fakes.usb);
    host.fakes.usb.bind = async (busId) => {
      await gate;
      return realBind(busId);
    };
    const first = handlers()["usb.bind"]({ busId: "2-1" }, call);
    expect(await codeOf(handlers()["usb.bind"]({ busId: "2-1" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("usb.unbind", () => {
  it("refuses an unknown device that the helper did not bind", async () => {
    host.fakes.usb.addDevice({ busId: "2-2", vendor: "aaaa", product: "bbbb", serial: "Z", bound: true });
    expect(await codeOf(handlers()["usb.unbind"]({ busId: "2-2" }, call))).toBe("NotAllowed");
    expect(await host.fakes.usb.status("2-2")).toBe("bound");
  });

  it("refuses an unlisted device", async () => {
    expect(await codeOf(handlers()["usb.unbind"]({ busId: "9-9" }, call))).toBe("NotFound");
  });

  it("unbinds a device the helper bound", async () => {
    await handlers()["usb.bind"]({ busId: "2-1" }, call);
    expect(await handlers()["usb.unbind"]({ busId: "2-1" }, call)).toEqual({});
    expect(await host.fakes.usb.status("2-1")).toBe("unbound");
  });

  it("unbinds a device whose fingerprint is in the disks table", async () => {
    host.fakes.usb.addDevice({ busId: "2-3", vendor: "1111", product: "2222", serial: "S", bound: true });
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    await handlers()["usb.unbind"]({ busId: "2-3" }, call);
    expect(await host.fakes.usb.status("2-3")).toBe("unbound");
  });

  it("refuses with Busy a device that holds an imported pool, leaving it bound", async () => {
    host.fakes.usb.addDevice({ busId: "2-4", vendor: "1111", product: "2222", serial: "", bound: true, blockDevices: ["sdx"] });
    host.seedDisk({ vendor: "1111", product: "2222", serial: "" });
    host.fakes.zfsHost.addPool({ name: "twin", guid: "444", imported: true, devices: ["sdx"] });
    expect(await codeOf(handlers()["usb.unbind"]({ busId: "2-4" }, call))).toBe("Busy");
    expect(await host.fakes.usb.status("2-4")).toBe("bound");
  });

  it("unbinds a device whose pool was exported", async () => {
    host.fakes.usb.addDevice({ busId: "2-4", vendor: "1111", product: "2222", serial: "S", bound: true, blockDevices: ["sdx"] });
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    host.fakes.zfsHost.addPool({ name: "exported", guid: "555", devices: ["sdx"] });
    await handlers()["usb.unbind"]({ busId: "2-4" }, call);
    expect(await host.fakes.usb.status("2-4")).toBe("unbound");
  });

  it("answers Busy for a second unbind on the same device while the first runs", async () => {
    host.seedDisk({ vendor: "0781", product: "5583", serial: "A1" });
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const realUnbind = host.fakes.usb.unbind.bind(host.fakes.usb);
    host.fakes.usb.unbind = async (busId) => {
      await gate;
      return realUnbind(busId);
    };
    const first = handlers()["usb.unbind"]({ busId: "2-1" }, call);
    expect(await codeOf(handlers()["usb.unbind"]({ busId: "2-1" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("usb.spinDown", () => {
  beforeEach(() => {
    host.fakes.usb.addDevice({ busId: "2-4", vendor: "1111", product: "2222", serial: "S", bound: true, blockDevices: ["sdx"] });
  });

  it("refuses an unlisted device", async () => {
    expect(await codeOf(handlers()["usb.spinDown"]({ busId: "9-9" }, call))).toBe("NotFound");
    expect(host.fakes.usb.spunDown).toEqual([]);
  });

  it("refuses a listed device that is not a known disk", async () => {
    expect(await codeOf(handlers()["usb.spinDown"]({ busId: "2-4" }, call))).toBe("NotAllowed");
    expect(host.fakes.usb.spunDown).toEqual([]);
  });

  it("spins down the block device its own USB lookup found", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    expect(await handlers()["usb.spinDown"]({ busId: "2-4" }, call)).toEqual({});
    expect(host.fakes.usb.spunDown).toEqual(["sdx"]);
  });

  it("refuses with Busy while a pool on the device is still imported", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    host.fakes.zfsHost.addPool({ name: "tank", guid: "444", imported: true, devices: ["sdx"] });
    expect(await codeOf(handlers()["usb.spinDown"]({ busId: "2-4" }, call))).toBe("Busy");
    expect(host.fakes.usb.spunDown).toEqual([]);
  });

  it("fails with NotFound when the device has no block device", async () => {
    host.fakes.usb.addDevice({ busId: "2-5", vendor: "3333", product: "4444", serial: "T", bound: true, blockDevices: [] });
    host.seedDisk({ vendor: "3333", product: "4444", serial: "T" });
    expect(await codeOf(handlers()["usb.spinDown"]({ busId: "2-5" }, call))).toBe("NotFound");
  });

  it("takes only a bus id, never a device path", () => {
    expect(helperOperations["usb.spinDown"].arguments.safeParse({ busId: "2-4" }).success).toBe(true);
    for (const args of [{ busId: "/dev/sdb" }, { busId: "2-4", blockDevice: "sdb" }, { blockDevice: "sdb" }]) {
      expect(helperOperations["usb.spinDown"].arguments.safeParse(args).success).toBe(false);
    }
  });
});
