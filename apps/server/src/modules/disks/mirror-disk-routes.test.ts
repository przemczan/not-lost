import type { DiskPreparation, MirrorDiskChange, PoolStatusView } from "@notlost/contracts";
import { addDisk, auditEntries, listDisks, setPoolProblem } from "@notlost/core";
import { FakeDiskPreparation, FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { isAddedDisk } from "./recognition.ts";
import { seedDisk } from "./test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

const NEW_BUS = "4-1";

beforeEach(async () => {
  usb = new FakeUsbPort();
  const devices = new FakeDiskPreparation();
  zfsHost = new FakeZfsHost({ devices });
  helper = createFakeHelperClient({ usb, zfsHost, devices });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  helper.knowStoredDisks((device) => listDisks(server.app.database.db).some((disk) => isAddedDisk(disk, device)));
  await server.signIn();
});

afterEach(async () => {
  await server.app.close();
});

const db = () => server.app.database.db;
const audit = () => db().select().from(auditEntries).all();
const send = (method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
  server.request({ method, url, ...(payload === undefined ? {} : { payload }) });
const codeOf = (response: Awaited<ReturnType<typeof send>>) => [response.statusCode, response.json<{ code: string }>().code];

const diskRow = (id: string, serial: string, busId: string) => ({
  id,
  label: `Disk ${id}`,
  usbVendor: "0781",
  usbProduct: "5583",
  usbSerial: serial,
  usbPort: busId,
  usbModel: "Fake Disk",
  sizeBytes: 1e12,
});

function plugNew(): void {
  usb.addDevice({
    busId: NEW_BUS,
    vendor: "1234",
    product: "9999",
    serial: "NEW",
    blockDevices: ["sdx"],
    model: "Big Disk",
    sizeBytes: 2e12,
  });
}

/** A Single Pool `tank` on Disk d1, imported. */
async function singlePool(): Promise<void> {
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sda"] });
  const member = { vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true };
  const guid = zfsHost.addPool({ name: "tank", imported: true, devices: ["sda"], members: [member] });
  seedDisk(db(), { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1", vdevGuid: "7001", label: "Photos" });
  await vi.waitFor(() => {
    expect(server.app.services.disks.getPool("p1")?.state).toBe("imported");
  });
}

/** A Mirror `twin` on Disks d1 and d2, imported, or with its second side on no Disk. */
async function mirrorPool({ secondAdded = true } = {}): Promise<void> {
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sda"] });
  const sideA = { vdevGuid: "8001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true };
  const sideB = { ...sideA, vdevGuid: "8002", disk: "sdb" };
  const sides = [sideA, sideB];
  if (secondAdded) usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", bound: true, blockDevices: ["sdb"] });
  const guid = zfsHost.addPool({
    name: "twin",
    imported: secondAdded,
    devices: secondAdded ? ["sda", "sdb"] : ["sda"],
    members: secondAdded ? sides : [sideA],
    absentMembers: secondAdded ? [] : ["8002"],
    layout: "mirror",
  });
  const now = new Date().toISOString();
  if (secondAdded) addDisk(db(), { disk: diskRow("d2", "S2", "2-2"), pools: [] }, now);
  addDisk(
    db(),
    {
      disk: diskRow("d1", "S1", "2-1"),
      pools: [
        {
          pool: { id: "p1", name: "twin", guid, layout: "mirror" },
          members: sides.map((side, index) => ({
            diskId: index === 0 ? "d1" : secondAdded ? "d2" : null,
            vdevGuid: side.vdevGuid,
            partitionUuid: null,
            partitionNumber: null,
            wholeDisk: true,
          })),
        },
      ],
    },
    now,
  );
  const state = secondAdded ? "imported" : "not-imported";
  await vi.waitFor(() => {
    expect(server.app.services.disks.getPool("p1")?.state).toBe(state);
  });
}

async function confirm(payload: object): Promise<{ id: string; typed: string }> {
  const response = await send("POST", "/api/confirmations", payload);
  expect(response.statusCode).toBe(200);
  const issued = response.json<{ confirmationId: string; phrase: string }>();
  return { id: issued.confirmationId, typed: issued.phrase };
}

async function wipeNew(): Promise<void> {
  expect((await send("GET", `/api/disk-preparations/${NEW_BUS}`)).statusCode).toBe(200);
  const confirmation = await confirm({ operation: "disk.wipe", target: NEW_BUS });
  expect((await send("POST", `/api/disk-preparations/${NEW_BUS}/wipe`, { confirmation })).statusCode).toBe(200);
}

describe("the mirror disk routes", () => {
  it("adds a mirror disk from Start to Add disk, and gives the Pool back", async () => {
    await singlePool();
    plugNew();

    const started = await send("POST", "/api/pools/p1/mirror", { mode: "add" });
    expect(started.statusCode).toBe(200);
    expect(started.json<MirrorDiskChange>()).toMatchObject({ step: "pick", blocked: null, staying: { vdevGuid: "7001" } });
    expect((await send("GET", `/api/pools/p1/mirror?mode=add&busId=${NEW_BUS}`)).json()).toMatchObject({ step: "wipe" });
    const early = await send("POST", "/api/pools/p1/mirror/attach", { busId: NEW_BUS });
    expect(codeOf(early)).toEqual([409, "not-prepared"]);

    await wipeNew();
    const attached = await send("POST", "/api/pools/p1/mirror/attach", { busId: NEW_BUS });
    expect(attached.statusCode).toBe(200);
    const change = attached.json<MirrorDiskChange>();
    expect(change).toMatchObject({ step: "add", busId: NEW_BUS, newVdevGuid: expect.any(String) });
    const status = (await send("GET", "/api/pools/p1/status")).json<{ status: PoolStatusView }>().status;
    expect(status.members.map((member) => [member.vdevGuid, member.replacing])).toEqual([
      ["7001", null],
      [change.newVdevGuid, null],
    ]);

    expect((await send("POST", `/api/disk-preparations/${NEW_BUS}/add`, { label: "Photos B" })).statusCode).toBe(202);
    await vi.waitFor(async () => {
      expect((await send("GET", "/api/pools/p1/mirror?mode=add")).json<MirrorDiskChange>().preparation?.addition).toMatchObject({
        status: "added",
      });
    });
    expect((await send("DELETE", "/api/pools/p1/mirror")).statusCode).toBe(204);
    expect(server.app.services.disks.getPool("p1")?.leases.map((lease) => lease.holderId)).not.toContain("mirror-disk");
  });

  it("answers refusals with their status", async () => {
    await singlePool();
    expect(codeOf(await send("POST", "/api/pools/nope/mirror", { mode: "add" }))).toEqual([404, "not-found"]);
    expect(codeOf(await send("GET", "/api/pools/nope/mirror?mode=add"))).toEqual([404, "not-found"]);
    expect(codeOf(await send("POST", "/api/pools/p1/mirror", { mode: "replace", member: "7001" }))).toEqual([409, "wrong-layout"]);
    expect(codeOf(await send("POST", "/api/pools/p1/mirror", { mode: "sideways" }))).toEqual([400, "invalid-request"]);
    expect((await send("DELETE", "/api/pools/p1/mirror")).statusCode).toBe(204);
  });

  it("replaces a side with a typed confirmation, and answers a host failure with 502", async () => {
    await mirrorPool();
    plugNew();
    expect((await send("POST", "/api/pools/p1/mirror", { mode: "replace", member: "8002" })).json()).toMatchObject({
      leaving: { vdevGuid: "8002", diskId: "d2", diskFate: "forgotten" },
    });

    const unknown = await send("POST", "/api/confirmations", {
      operation: "pool.replaceMirrorDisk",
      target: "twin",
      member: "9",
      busId: NEW_BUS,
    });
    expect(codeOf(unknown)).toEqual([404, "not-found"]);
    const unwiped = await send("POST", "/api/confirmations", {
      operation: "pool.replaceMirrorDisk",
      target: "twin",
      member: "8002",
      busId: NEW_BUS,
    });
    expect(codeOf(unwiped)).toEqual([409, "not-prepared"]);

    await wipeNew();
    const request = { operation: "pool.replaceMirrorDisk", target: "twin", member: "8002", busId: NEW_BUS };
    helper.hostFailsNext("pool.replaceMirrorDisk", "cannot replace 8002");
    const failed = await send("POST", "/api/pools/p1/mirror/replace", {
      busId: NEW_BUS,
      member: "8002",
      confirmation: await confirm(request),
    });
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "replace-failed", message: "cannot replace 8002" }]);

    const confirmation = await confirm(request);
    expect(confirmation.typed).toBe("twin");
    const replaced = await send("POST", "/api/pools/p1/mirror/replace", { busId: NEW_BUS, member: "8002", confirmation });
    expect(replaced.statusCode).toBe(200);
    const newGuid = replaced.json<MirrorDiskChange>().newVdevGuid;
    const status = (await send("GET", "/api/pools/p1/status")).json<{ status: PoolStatusView }>().status;
    expect(status.members.map((member) => [member.vdevGuid, member.diskId, member.replacing])).toEqual([
      ["8001", "d1", null],
      ["8002", "d2", "old"],
      [newGuid, null, "new"],
    ]);
    expect(audit().map((entry) => [entry.action, entry.result])).toEqual([
      ["disk-wipe", "succeeded"],
      ["mirror-disk-replace", "failed"],
      ["mirror-disk-replace", "succeeded"],
    ]);
    const preparation = (await send("GET", `/api/disk-preparations/${NEW_BUS}`)).json<DiskPreparation>();
    expect(preparation.step).toBe("add");
  });

  it("marks a never-added other disk lost: 204, then 409; 404 for an unknown member", async () => {
    await mirrorPool({ secondAdded: false });
    expect(codeOf(await send("POST", "/api/pools/p1/members/8002/lost"))).toEqual([409, "not-incomplete"]);
    setPoolProblem(db(), "p1", { code: "pool-incomplete", message: "Add it.", at: new Date().toISOString() });

    expect(codeOf(await send("POST", "/api/pools/p1/members/9/lost"))).toEqual([404, "not-found"]);
    expect(codeOf(await send("POST", "/api/pools/nope/members/8002/lost"))).toEqual([404, "not-found"]);
    expect((await send("POST", "/api/pools/p1/members/8002/lost")).statusCode).toBe(204);
    expect(server.app.services.disks.getPool("p1")?.problem?.code).toBe("pool-degraded");
    expect(audit().map((entry) => entry.action)).toEqual(["mirror-disk-lost"]);
    expect(codeOf(await send("POST", "/api/pools/p1/members/8002/lost"))).toEqual([409, "not-incomplete"]);
  });
});
