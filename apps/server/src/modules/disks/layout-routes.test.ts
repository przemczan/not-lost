import type { DiskLayout, HostPartition } from "@notlost/contracts";
import { addDisk, listDisks } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { isAddedDisk } from "./recognition.ts";
import { seedDisk } from "./test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

beforeEach(async () => {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  helper.knowStoredDisks((device) => listDisks(server.app.database.db).some((disk) => isAddedDisk(disk, device)));
  await server.signIn();
});

afterEach(async () => {
  await server.app.close();
});

const db = () => server.app.database.db;
const getLayout = (diskId: string) => server.request({ method: "GET", url: `/api/disks/${diskId}/layout` });

const partition = (number: number, uuid: string, sizeBytes: number): HostPartition => ({
  number,
  uuid,
  typeGuid: "6A898CC3-1DD2-11B2-99A6-080020C9DE00",
  startBytes: number * 1e9,
  sizeBytes,
  fileSystem: "zfs_member",
  label: null,
});

async function powerOf(diskId: string, power: string): Promise<void> {
  await vi.waitFor(() => {
    expect(server.app.services.disks.get(diskId)?.state.power).toBe(power);
  });
}

/** Disk d1 at 2-1 with a Whole-disk Single Pool p1 `tank`, imported (awake) or not (asleep). */
async function wholeDiskPool({ imported = true } = {}): Promise<void> {
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: imported, blockDevices: ["sda"] });
  const member = { vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true };
  const guid = zfsHost.addPool({ name: "tank", imported, devices: ["sda"], members: [member] });
  seedDisk(db(), { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1", vdevGuid: "7001" });
  await powerOf("d1", imported ? "awake" : "asleep");
}

/** Disk d1 at 2-1 with a Single Pool p1 `tank` on Partition 1, imported. */
async function partitionPool(): Promise<void> {
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sda"] });
  const member = { vdevGuid: "7001", disk: "sda", partitionUuid: "dddd-0001", partitionNumber: 1, wholeDisk: false };
  const guid = zfsHost.addPool({ name: "tank", imported: true, devices: ["sda"], members: [member] });
  seedDisk(db(), { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  await powerOf("d1", "awake");
}

describe("GET /api/disks/:diskId/layout", () => {
  it("reads an awake Disk's partitions with the Pool on each, matched by the member's partition UUID", async () => {
    usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sda"] });
    const member = { vdevGuid: "7001", disk: "sda", partitionUuid: "aaaa-0001", partitionNumber: 1, wholeDisk: false };
    const guid = zfsHost.addPool({ name: "tank", imported: true, devices: ["sda"], members: [member] });
    addDisk(
      db(),
      {
        disk: {
          id: "d1",
          label: "Photos",
          usbVendor: "0781",
          usbProduct: "5583",
          usbSerial: "S1",
          usbPort: "2-1",
          usbModel: "Fake Disk",
          sizeBytes: 2e12,
        },
        pools: [
          {
            pool: { id: "p1", name: "tank", guid, layout: "single" },
            members: [{ diskId: "d1", vdevGuid: "7001", partitionUuid: "AAAA-0001", partitionNumber: 1, wholeDisk: false }],
          },
        ],
      },
      new Date().toISOString(),
    );
    helper.setLayout("2-1", {
      sizeBytes: 2e12,
      tableType: "gpt",
      partitions: [partition(2, "bbbb-0002", 7e11), partition(1, "aaaa-0001", 1e12)],
    });
    await powerOf("d1", "awake");

    const response = await getLayout("d1");

    expect(response.statusCode).toBe(200);
    expect(response.json<DiskLayout>()).toEqual({
      read: true,
      sizeBytes: 2e12,
      partitions: [
        { number: 1, sizeBytes: 1e12, poolId: "p1" },
        { number: 2, sizeBytes: 7e11, poolId: null },
      ],
      wholeDiskPoolId: null,
      addPool: "no-space",
    });
    expect(helper.callsTo("disk.readPoolSpaces")).toEqual([`disk.readPoolSpaces {"busId":"2-1"}`]);
  });

  it("names the Pool on the Whole disk", async () => {
    await wholeDiskPool();
    helper.setLayout("2-1", { sizeBytes: 1e12, tableType: "gpt", partitions: [partition(1, "cccc-0001", 99e10)] });

    const response = await getLayout("d1");

    expect(response.statusCode).toBe(200);
    expect(response.json<DiskLayout>()).toEqual({
      read: true,
      sizeBytes: 1e12,
      partitions: [{ number: 1, sizeBytes: 99e10, poolId: null }],
      wholeDiskPoolId: "p1",
      addPool: "whole-disk-pool",
    });
  });

  it("offers Add a pool on a GPT Disk with free space beside its imported Pool", async () => {
    await partitionPool();
    helper.setLayout("2-1", {
      sizeBytes: 2e12,
      tableType: "gpt",
      partitions: [partition(1, "dddd-0001", 1e12)],
      freeSpaces: [{ startBytes: 1e12 + 1048576, sizeBytes: 5e11 }],
    });

    const layout = (await getLayout("d1")).json<DiskLayout>();

    expect(layout).toMatchObject({ read: true, addPool: null });
  });

  it("says why a Disk with an MBR table offers no space", async () => {
    await partitionPool();
    helper.setLayout("2-1", { sizeBytes: 2e12, tableType: "dos", partitions: [partition(1, "dddd-0001", 1e12)] });

    const layout = (await getLayout("d1")).json<DiskLayout>();

    expect(layout).toMatchObject({ read: true, addPool: "wrong-table" });
  });

  it("never reads a sleeping Disk, which the read would wake", async () => {
    await wholeDiskPool({ imported: false });

    const response = await getLayout("d1");

    expect(response.statusCode).toBe(200);
    expect(response.json<DiskLayout>()).toEqual({ read: false, reason: "asleep", message: null });
    expect(helper.callsTo("disk.readPoolSpaces")).toEqual([]);
  });

  it("answers not-found for a Disk that isn't plugged in", async () => {
    seedDisk(db(), { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid: "1001", poolId: "p1", vdevGuid: "7001" });
    await powerOf("d1", "not-found");

    const response = await getLayout("d1");

    expect(response.statusCode).toBe(200);
    expect(response.json<DiskLayout>()).toEqual({ read: false, reason: "not-found", message: null });
    expect(helper.callsTo("disk.readPoolSpaces")).toEqual([]);
  });

  it("answers unreadable when the helper fails to read the layout", async () => {
    await wholeDiskPool();
    helper.failNext("disk.readPoolSpaces", new HelperError("CommandFailed", "wipefs: I/O error"));

    const response = await getLayout("d1");

    expect(response.statusCode).toBe(200);
    expect(response.json<DiskLayout>()).toEqual({ read: false, reason: "unreadable", message: "wipefs: I/O error" });
  });

  it("answers unreadable with no message when the call fails without the helper's reason", async () => {
    await wholeDiskPool();
    helper.failNext("disk.readPoolSpaces", new Error("socket closed"));

    const response = await getLayout("d1");

    expect(response.json<DiskLayout>()).toEqual({ read: false, reason: "unreadable", message: null });
  });

  it("answers 404 for an unknown Disk", async () => {
    const response = await getLayout("nope");

    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe("not-found");
  });
});
