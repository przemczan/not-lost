import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "./test-kit.ts";

let tmpDir: string;
let helper: TestHelper;
let server: TestServer;

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  helper = await startTestHelper({ tmpDir });
  server = await startTestServer({
    databasePath: helper.host.databasePath,
    helper: createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 }),
    diskTimings: { presenceIntervalMs: 25, wakePollMs: 10 },
  });
});

afterEach(async () => {
  await server.app.close();
  await helper.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("the disks service on a real helper", () => {
  it("wakes a pool and sleeps its disk through the socket, with the helper's own checks", async () => {
    helper.fakes.usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", blockDevices: ["sdb"] });
    const guid = helper.fakes.zfsHost.addPool({ name: "tank", devices: ["sdb"], datasets: [{ name: "data" }] });
    seedDisk(server.app.database.db, { id: "d1", label: "Photos", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
    const listImportable = vi.spyOn(helper.fakes.fileSystem, "listImportablePools");
    const { disks } = server.app.services;
    // The first pass ran before the disk was added; the next one sees it.
    await vi.waitFor(() => {
      expect(disks.state("d1").power).toBe("asleep");
    });
    // The poll runs a few times without ever scanning the importable pools.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(listImportable).not.toHaveBeenCalled();

    await expect(disks.ensurePoolAwake("p1")).resolves.toMatchObject({ poolId: "p1", poolName: "tank", locked: false });
    // The first wake filled the member's facts from the host.
    expect(disks.getPool("p1")?.members).toMatchObject([{ diskId: "d1", wholeDisk: true, partitionUuid: null }]);
    expect(disks.state("d1")).toMatchObject({ power: "awake", poolImported: true });

    await disks.sleep("d1");
    expect(disks.state("d1").power).toBe("asleep");
    expect(await helper.fakes.usb.status("2-1")).toBe("unbound");
    expect(helper.fakes.usb.spunDown).toEqual(["sdb"]);
    expect(disks.state("d1").problem).toBeNull();
  });

  it("reports helper-unavailable when the helper goes away", async () => {
    await server.app.services.disks.ready;
    await helper.close();

    await vi.waitFor(async () => {
      await expect(server.app.services.disks.listUsbDisks()).rejects.toMatchObject({ code: "helper-unavailable" });
    });
  });
});
