import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { CommandNotFound } from "@notlost/host";
import { healthySmartReport } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperFailure, toHelperFailure } from "../failure.ts";
import { usbLockKey } from "../locks.ts";
import { createTestHost, type TestHost } from "../testing/context.ts";
import { diskHandlers } from "./disk.ts";

const call = { signal: new AbortController().signal };

let directory: string;
let host: TestHost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-disk-"));
  host = createTestHost({ tmpDir: directory });
  host.fakes.usb.addDevice({ busId: "2-4", vendor: "1111", product: "2222", serial: "S", bound: true, blockDevices: ["sdx"] });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const readHealth = (busId: string) => diskHandlers(host.context)["disk.readHealth"]({ busId }, call);

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    return toHelperFailure(error).code;
  }
  return "none";
}

describe("disk.readHealth", () => {
  it("passes the report of the block device its own USB lookup found through", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    host.fakes.smart.setReport("sdx", { pendingSectors: 8 });
    const reading = await readHealth("2-4");
    expect(reading).toEqual({ kind: "report", report: healthySmartReport({ pendingSectors: 8 }) });
    expect(helperOperations["disk.readHealth"].result.safeParse(reading).success).toBe(true);
    expect(host.fakes.smart.reads).toEqual(["sdx"]);
  });

  it("passes an unavailable reading through", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    const unavailable = { kind: "unavailable", reason: "This USB adapter doesn't pass SMART data through." } as const;
    host.fakes.smart.setReading("sdx", unavailable);
    const reading = await readHealth("2-4");
    expect(reading).toEqual(unavailable);
    expect(helperOperations["disk.readHealth"].result.safeParse(reading).success).toBe(true);
  });

  it("refuses an unlisted bus id, and a listed device that is not a known disk", async () => {
    expect(await codeOf(readHealth("9-9"))).toBe("NotFound");
    expect(await codeOf(readHealth("2-4"))).toBe("NotAllowed");
    expect(host.fakes.smart.reads).toEqual([]);
  });

  it("fails with NotFound when the device has no block device", async () => {
    host.fakes.usb.addDevice({ busId: "2-5", vendor: "3333", product: "4444", serial: "T", bound: true, blockDevices: [] });
    host.seedDisk({ vendor: "3333", product: "4444", serial: "T" });
    const error = await readHealth("2-5").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HelperFailure);
    expect(error).toMatchObject({ code: "NotFound" });
    expect(host.fakes.smart.reads).toEqual([]);
  });

  it("refuses with Busy while another operation holds the device", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    const { promise, resolve } = Promise.withResolvers<void>();
    const held = host.context.locks.run(usbLockKey("2-4"), () => promise);
    expect(await codeOf(readHealth("2-4"))).toBe("Busy");
    resolve();
    await held;
  });

  it("answers CommandFailed when smartctl is missing", async () => {
    host.seedDisk({ vendor: "1111", product: "2222", serial: "S" });
    host.fakes.smart.failures.failNext("read", new CommandNotFound("smartctl"));
    expect(await codeOf(readHealth("2-4"))).toBe("CommandFailed");
  });

  it("takes only a bus id, never a device path", () => {
    expect(helperOperations["disk.readHealth"].arguments.safeParse({ busId: "2-4" }).success).toBe(true);
    for (const args of [{ busId: "/dev/sdb" }, { busId: "2-4", blockDevice: "sdb" }, { blockDevice: "sdb" }]) {
      expect(helperOperations["disk.readHealth"].arguments.safeParse(args).success).toBe(false);
    }
  });
});
