import type { HostPartition, PoolAddition, PoolSpaceView } from "@notlost/contracts";
import { fillPoolMember, listDisks } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { isAddedDisk } from "./recognition.ts";
import { seedDisk } from "./test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const FREE_START = 700 * GiB;
const ZFS = "6A898CC3-1DD2-11B2-99A6-080020736631";

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

const partition = (number: number, startBytes: number, sizeBytes: number, fileSystem: string | null): HostPartition => ({
  number,
  uuid: `uuid-${String(number)}`,
  typeGuid: ZFS,
  startBytes,
  sizeBytes,
  fileSystem,
  label: fileSystem === null ? null : "tank",
});

beforeEach(async () => {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  helper.knowStoredDisks((device) => listDisks(server.app.database.db).some((disk) => isAddedDisk(disk, device)));
  await server.signIn();
  // Disk d1 at 2-1: Pool p1 `tank` imported on Partition 1, an empty Partition 2, a destroyed pool's Partition 3, and
  // free space after it.
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sda"] });
  const member = { vdevGuid: "7001", disk: "sda", partitionUuid: "uuid-1", partitionNumber: 1, wholeDisk: false };
  const guid = zfsHost.addPool({ name: "tank", guid: "31001", imported: true, devices: ["sda"], members: [member] });
  seedDisk(db(), { id: "d1", label: "Photos", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  fillPoolMember(db(), "p1", "d1", { vdevGuid: "7001", partitionUuid: "uuid-1", partitionNumber: 1, wholeDisk: false });
  helper.setLayout("2-1", {
    sizeBytes: 1000 * GiB,
    tableType: "gpt",
    partitions: [
      partition(1, MiB, 400 * GiB, "zfs_member"),
      partition(2, 400 * GiB, 100 * GiB, null),
      partition(3, 500 * GiB, 200 * GiB, "zfs_member"),
    ],
    freeSpaces: [{ startBytes: FREE_START, sizeBytes: 300 * GiB }],
  });
  helper.setDestroyedLabel("2-1", 3, { name: "old-backup", guid: "4242" });
  await vi.waitFor(() => {
    if (server.app.services.disks.get("d1")?.state.power !== "awake") throw new Error("The disk is not awake yet.");
  });
});

afterEach(async () => {
  await server.app.close();
});

const db = () => server.app.database.db;
const getSpace = (diskId = "d1") => server.request({ method: "GET", url: `/api/disks/${diskId}/pool-space` });
const startAdd = (payload: object, diskId = "d1") =>
  server.request({ method: "POST", url: `/api/disks/${diskId}/pool-additions`, payload });
const getAddition = (id: string) => server.request({ method: "GET", url: `/api/pool-additions/${id}` });
const freeSpace = { kind: "free-space", startBytes: FREE_START, sizeBytes: "rest" };

describe("GET /api/disks/:diskId/pool-space", () => {
  it("answers the Disk's spaces, with the stored Pool on its Partition", async () => {
    const response = await getSpace();

    expect(response.statusCode).toBe(200);
    expect(response.json<PoolSpaceView>()).toMatchObject({
      diskId: "d1",
      diskLabel: "Photos",
      busId: "2-1",
      blocked: null,
      pools: [{ id: "p1", name: "tank" }],
      spaces: [
        { kind: "refused-partition", number: 1, reason: "pool-label", poolId: "p1" },
        { kind: "empty-partition", number: 2 },
        { kind: "destroyed-pool", number: 3, oldPool: { name: "old-backup", guid: "4242" } },
        { kind: "free-space", startBytes: FREE_START },
      ],
    });
  });

  it("answers 404 for an unknown Disk and 503 without the helper", async () => {
    expect((await getSpace("nope")).statusCode).toBe(404);
    helper.setUnavailable(true);
    const response = await getSpace();
    expect(response.statusCode).toBe(503);
    expect(response.json<{ code: string }>().code).toBe("helper-unavailable");
  });
});

describe("POST /api/disks/:diskId/pool-additions", () => {
  it("answers 202 at exporting, and the addition reads done once the Pool is added", async () => {
    const response = await startAdd({ space: freeSpace, name: "fresh" });

    expect(response.statusCode).toBe(202);
    const started = response.json<PoolAddition>();
    expect(started).toMatchObject({ diskId: "d1", diskLabel: "Photos", step: "exporting", poolName: "fresh", error: null });
    await vi.waitFor(async () => {
      expect((await getAddition(started.id)).json<PoolAddition>()).toMatchObject({
        step: "done",
        poolId: expect.any(String),
        exportedPools: [{ guid: "31001", poolId: "p1", name: "tank", reimported: true, message: null }],
      });
    });
    const audit = await server.request({ method: "GET", url: "/api/audit?page=1" });
    expect(audit.body).toContain("pool-add");
  });

  it("answers the refusals as 409 with their codes, and an invalid name as 400", async () => {
    const taken = await startAdd({ space: freeSpace, name: "tank" });
    expect(taken.statusCode).toBe(409);
    expect(taken.json<{ code: string }>().code).toBe("name-taken");
    const unconfirmed = await startAdd({ space: { kind: "destroyed-pool", number: 3 }, name: "fresh" });
    expect(unconfirmed.statusCode).toBe(409);
    expect(unconfirmed.json<{ code: string }>().code).toBe("confirmation-required");
    const invalid = await startAdd({ space: freeSpace, name: "1bad name" });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json<{ code: string }>().code).toBe("invalid-name");
    expect((await startAdd({ space: freeSpace, name: "fresh" }, "nope")).statusCode).toBe(404);
  });
});

describe("GET /api/pool-additions/:additionId", () => {
  it("answers 404 for an unknown addition", async () => {
    const response = await getAddition("nope");

    expect(response.statusCode).toBe(404);
    expect(response.json<{ code: string }>().code).toBe("not-found");
  });
});

const confirm = (busId: string) =>
  server.request({
    method: "POST",
    url: "/api/confirmations",
    payload: { operation: "partition.clearDestroyedPool", target: busId, partition: 3 },
  });

describe("POST /api/confirmations for partition.clearDestroyedPool", () => {
  it("issues it for an added Disk's USB disk, the old pool's name as the phrase", async () => {
    const response = await confirm("2-1");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      phrase: "old-backup",
      preview: { operation: "partition.clearDestroyedPool", busId: "2-1", partition: { number: 3, uuid: "uuid-3" } },
    });
  });

  it("refuses a USB disk that isn't added", async () => {
    usb.addDevice({ busId: "4-1", vendor: "1234", product: "9999", serial: "NEW", bound: true, blockDevices: ["sdx"] });

    const response = await confirm("4-1");

    expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([409, "not-stored"]);
    expect(helper.callsTo("confirmation.issue")).toEqual([]);
  });
});
