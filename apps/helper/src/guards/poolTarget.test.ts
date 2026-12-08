import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UsbDisk } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBlockTree } from "../testing/blockTree.ts";
import { createFakes, createTestHost, readOnlyRefusal, type HelperFakes, type TestHost } from "../testing/context.ts";
import { refusalOf } from "../testing/datasetHost.ts";

const BUS_ID = "2-4";
const STORED = { vendor: "1111", product: "2222", serial: "S" };

let directory: string;
let fakes: HelperFakes;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-pool-target-"));
  fakes = createFakes();
  fakes.usb.addDevice({ busId: BUS_ID, ...STORED, bound: true, blockDevices: ["sdx"] });
  fakes.usb.addDevice({ busId: "3-1", vendor: "3333", product: "4444", serial: "T", bound: true, blockDevices: ["sdy"] });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function hostWith(protectedPools: readonly string[] = []): TestHost {
  const blockUsage = writeBlockTree(join(directory, "host"), { disks: [] });
  return createTestHost({ tmpDir: directory, fakes, blockUsage, protectedPools });
}

async function listed(busId: string): Promise<UsbDisk> {
  const device = (await fakes.usb.listDisks()).find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new Error(`no ${busId}`);
  return device;
}

const member = (vdevGuid: string, disk: string) => ({ vdevGuid, disk, partitionUuid: null, partitionNumber: null, wholeDisk: true });

describe("poolTarget", () => {
  it("takes a stored pool on a stored Disk and answers its USB devices", async () => {
    fakes.zfsHost.addPool({ name: "tank", guid: "10", imported: true, members: [member("11", "sdx")] });
    const host = hostWith();
    host.seedDisk({ ...STORED, poolName: "tank", poolGuid: "10", vdevGuid: "11" });
    await expect(host.context.poolTargets.poolTarget("tank")).resolves.toMatchObject({
      pool: { guid: "10" },
      devices: [{ busId: BUS_ID }],
    });
  });

  it("refuses a stored pool imported read-only (pool-read-only)", async () => {
    fakes.zfsHost.addPool({ name: "tank", guid: "10", imported: true, readOnly: true, members: [member("11", "sdx")] });
    const host = hostWith();
    host.seedDisk({ ...STORED, poolName: "tank", poolGuid: "10", vdevGuid: "11" });
    await expect(host.context.poolTargets.poolTarget("tank")).rejects.toMatchObject(readOnlyRefusal("tank"));
  });

  it("takes a pool the helper imported on a disk being prepared", async () => {
    const guid = fakes.zfsHost.addPool({ name: "fresh", imported: true, devices: ["sdy"] });
    const host = hostWith();
    host.context.guard.noteImported(guid);
    host.context.preparingDisks.markPrepared(await listed("3-1"));
    expect(await refusalOf(host.context.poolTargets.poolTarget("fresh"))).toBe("none");
  });

  it("refuses a system pool first (target-system), imported or not", async () => {
    fakes.zfsHost.addPool({ name: "rpool", imported: false, devices: ["sda"] });
    expect(await refusalOf(hostWith(["rpool"]).context.poolTargets.poolTarget("rpool"))).toBe("NotAllowed/target-system");
  });

  it("refuses a pool that isn't imported (NotFound) and one whose GUID isn't known (NotAllowed)", async () => {
    fakes.zfsHost.addPool({ name: "old", imported: false, devices: ["sdx"] });
    fakes.zfsHost.addPool({ name: "stranger", imported: true, devices: ["sdx"] });
    const host = hostWith();
    expect(await refusalOf(host.context.poolTargets.poolTarget("old"))).toBe("NotFound");
    expect(await refusalOf(host.context.poolTargets.poolTarget("stranger"))).toBe("NotAllowed");
  });

  it("refuses a pool that gained a device on an internal disk (target-system)", async () => {
    fakes.zfsHost.addPool({ name: "tank", guid: "10", imported: true, members: [member("11", "sdx"), member("12", "sda")] });
    const host = hostWith();
    host.seedDisk({ ...STORED, poolName: "tank", poolGuid: "10", vdevGuid: "11" });
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("NotAllowed/target-system");
  });

  it("refuses a pool with a device on a USB disk that is neither stored nor being prepared (target-system)", async () => {
    fakes.zfsHost.addPool({ name: "tank", guid: "10", imported: true, members: [member("11", "sdx"), member("12", "sdy")] });
    const host = hostWith();
    host.seedDisk({ ...STORED, poolName: "tank", poolGuid: "10", vdevGuid: "11" });
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("NotAllowed/target-system");
    host.context.preparingDisks.markPrepared(await listed("3-1"));
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("none");
  });

  it("refuses a pool on a disk that was being prepared but is no longer listed", async () => {
    const guid = fakes.zfsHost.addPool({ name: "fresh", imported: true, devices: ["sdy"] });
    const host = hostWith();
    host.context.guard.noteImported(guid);
    host.context.preparingDisks.markPrepared(await listed("3-1"));
    fakes.usb.removeDevice("3-1");
    expect(await refusalOf(host.context.poolTargets.poolTarget("fresh"))).toBe("NotAllowed/target-system");
  });

  it("allows a missing device only when its vdev GUID is a stored member's", async () => {
    fakes.zfsHost.addPool({ name: "tank", guid: "10", imported: true, layout: "mirror", members: [member("12", "sdx")] });
    const host = hostWith();
    host.seedDisk({ ...STORED, poolName: "tank", poolGuid: "10", vdevGuid: "11" });
    const status = fakes.fileSystem.poolStatus.bind(fakes.fileSystem);
    let missingVdev = "11";
    fakes.fileSystem.poolStatus = async (name) => {
      const read = await status(name);
      const gone = { ...read.members[0], vdevGuid: missingVdev, device: null, state: "unavailable" as const, replacing: null };
      return { ...read, members: [...read.members, { readErrors: 0, writeErrors: 0, checksumErrors: 0, ...gone }] };
    };
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("none");
    missingVdev = "99";
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("NotAllowed/target-system");
  });
});
