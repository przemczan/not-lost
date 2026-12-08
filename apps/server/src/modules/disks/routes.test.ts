import {
  diskAdditionSchema,
  diskDetailSchema,
  diskStateEventSchema,
  diskListSchema,
  poolDetailSchema,
  poolStatusResponseSchema,
} from "@notlost/contracts";
import { recordHealth, setPoolProblem } from "@notlost/core";
import { FakeSmartPort, FakeUsbPort, FakeZfsHost, healthySmartReport } from "@notlost/host/fakes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "./test-kit.ts";
import { createFakeHelperClient, runningScan, type FakeHelperClient } from "./testing.ts";

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

afterEach(async () => {
  await server.app.close();
});

async function start(options: { heartbeatMs?: number; signedIn?: boolean } = {}): Promise<void> {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost, smart: new FakeSmartPort() });
  server = await startTestServer({
    helper,
    diskTimings: { presenceIntervalMs: 20, wakePollMs: 5, poolStatusFreshMs: 0 },
    ...(options.heartbeatMs === undefined ? {} : { diskEventsHeartbeatMs: options.heartbeatMs }),
  });
  if (options.signedIn !== false) await server.signIn();
}

function seed(id: string, label: string): void {
  seedDisk(server.app.database.db, {
    id,
    label,
    serial: `S-${id}`,
    busId: `2-${id}`,
    poolName: `pool-${id}`,
    guid: `guid-${id}`,
    poolId: `p-${id}`,
  });
}

const post = (url: string, payload?: object) => server.request({ method: "POST", url, payload: payload ?? {} });

describe("the disks routes", () => {
  it("need a session", async () => {
    await start({ signedIn: false });

    expect((await server.request({ method: "GET", url: "/api/disks" })).statusCode).toBe(401);
    expect((await server.request({ method: "GET", url: "/api/disks/events" })).statusCode).toBe(401);
    expect((await server.request({ method: "POST", url: "/api/disks/d1/wake", headers: { origin: "http://evil.test" } })).statusCode).toBe(
      403,
    );
  });

  it("list and show disks, and answer 404 for an unknown one", async () => {
    await start();
    seed("d1", "Photos");

    const list = diskListSchema.parse((await server.request({ method: "GET", url: "/api/disks" })).json());
    expect(list.disks.map((disk) => disk.label)).toEqual(["Photos"]);
    const detail = await server.request({ method: "GET", url: "/api/disks/d1" });
    expect(diskDetailSchema.parse(detail.json())).toMatchObject({ id: "d1", usbSerial: "S-d1" });
    const missing = await server.request({ method: "GET", url: "/api/disks/nope" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: "not-found" });
  });

  it("show each disk's last health, and null for a disk never read", async () => {
    await start();
    seed("d1", "Photos");
    seed("d2", "Music");
    const readAt = "2026-01-01T00:00:00.000Z";
    recordHealth(server.app.database.db, "d1", { report: healthySmartReport({ reallocatedSectors: 12 }), unavailableReason: null, readAt });

    const list = diskListSchema.parse((await server.request({ method: "GET", url: "/api/disks" })).json());
    const health = Object.fromEntries(list.disks.map((disk) => [disk.id, disk.state.health]));
    expect(health).toEqual({
      d1: {
        status: "warning",
        reasons: [{ code: "reallocated-sectors", message: "12 sectors went bad and were moved out of use." }],
        readAt,
        unavailableReason: null,
        report: healthySmartReport({ reallocatedSectors: 12 }),
      },
      d2: null,
    });
    const detail = diskDetailSchema.parse((await server.request({ method: "GET", url: "/api/disks/d1" })).json());
    expect(detail.state.health).toMatchObject({ status: "warning", readAt });
  });

  it("changes the label and the sleep setting, and refuses an empty or used label", async () => {
    await start();
    seed("d1", "Photos");
    seed("d2", "Music");

    const ok = await server.request({
      method: "PATCH",
      url: "/api/disks/d1",
      payload: { label: "Pics", sleepWhenIdle: false, spinDownOnSleep: false },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ label: "Pics", sleepWhenIdle: false, spinDownOnSleep: false });
    const reloaded = await server.request({ method: "GET", url: "/api/disks/d1" });
    expect(reloaded.json()).toMatchObject({ spinDownOnSleep: false });
    expect((await server.request({ method: "GET", url: "/api/disks/d2" })).json()).toMatchObject({ spinDownOnSleep: true });
    const empty = await server.request({ method: "PATCH", url: "/api/disks/d1", payload: { label: "  " } });
    expect(empty.statusCode).toBe(400);
    expect(empty.json()).toMatchObject({ code: "label-missing" });
    const used = await server.request({ method: "PATCH", url: "/api/disks/d1", payload: { label: "Music" } });
    expect(used.statusCode).toBe(409);
    expect(used.json()).toMatchObject({ code: "label-in-use" });
    const unknown = await server.request({ method: "PATCH", url: "/api/disks/nope", payload: { label: "X" } });
    expect(unknown.statusCode).toBe(404);
    expect((await server.request({ method: "PATCH", url: "/api/disks/d1", payload: { colour: "red" } })).statusCode).toBe(400);
  });

  it("lists the USB disks", async () => {
    await start();
    usb.addDevice({ busId: "2-9", vendor: "0781", product: "5583", serial: "NEW", blockDevices: ["sdz"] });

    const response = await server.request({ method: "GET", url: "/api/usb-disks" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ devices: [{ busId: "2-9", serial: "NEW", bound: false, addedAs: null }] });
  });

  it("starts an addition and shows it, with its refusals", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-9", vendor: "0781", product: "5583", serial: "NEW", blockDevices: ["sdz"] });
    await server.app.services.disks.ready;

    const started = await post("/api/disk-additions", { busId: "2-9", label: "Backup" });
    expect(started.statusCode).toBe(202);
    const { additionId } = started.json<{ additionId: string }>();
    const shown = await server.request({ method: "GET", url: `/api/disk-additions/${additionId}` });
    expect(shown.json()).toMatchObject({ additionId, busId: "2-9", label: "Backup" });
    expect((await server.request({ method: "GET", url: "/api/disk-additions/nope" })).statusCode).toBe(404);

    const noLabel = await post("/api/disk-additions", { busId: "2-9", label: " " });
    expect(noLabel.statusCode).toBe(400);
    expect(noLabel.json()).toMatchObject({ code: "label-missing" });
    const used = await post("/api/disk-additions", { busId: "2-9", label: "Photos" });
    expect(used.statusCode).toBe(409);
    expect(used.json()).toMatchObject({ code: "label-in-use" });
    const unlisted = await post("/api/disk-additions", { busId: "9-9", label: "Other" });
    expect(unlisted.statusCode).toBe(409);
    expect(unlisted.json()).toMatchObject({ code: "not-listed" });
    expect((await post("/api/disk-additions", { label: "x" })).statusCode).toBe(400);
  });

  it("confirms a found addition with a 202, and refuses one that isn't found", async () => {
    await start();
    usb.addDevice({ busId: "2-9", vendor: "0781", product: "5583", serial: "NEW", blockDevices: ["sdz"] });
    zfsHost.addPool({ name: "backup", devices: ["sdz"] });
    await server.app.services.disks.ready;
    const { additionId } = (await post("/api/disk-additions", { busId: "2-9", label: "Backup" })).json<{ additionId: string }>();
    const shown = async () =>
      diskAdditionSchema.parse((await server.request({ method: "GET", url: `/api/disk-additions/${additionId}` })).json());
    await vi.waitFor(async () => {
      expect(await shown()).toMatchObject({ status: "found", pools: [{ name: "backup" }] });
    });

    expect((await post(`/api/disk-additions/${additionId}/confirm`)).statusCode).toBe(202);
    await vi.waitFor(async () => {
      expect(await shown()).toMatchObject({ status: "added", diskId: expect.any(String) });
    });
    const again = await post(`/api/disk-additions/${additionId}/confirm`);
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ code: "not-applicable" });
    const unknown = await post("/api/disk-additions/nope/confirm");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: "not-found" });
  });

  it("wakes a disk with a 202 and reports an unknown disk", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });

    expect((await post("/api/disks/d1/wake")).statusCode).toBe(202);
    expect((await post("/api/disks/nope/wake")).statusCode).toBe(404);
    await expect.poll(() => server.app.services.disks.state("d1").power).toBe("awake");
  });

  it("wakes a disk on a request without a body, and refuses an empty body declared as JSON with a 400", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });

    const emptyJson = await server.request({ method: "POST", url: "/api/disks/d1/wake", headers: { "content-type": "application/json" } });
    expect(emptyJson.statusCode).toBe(400);
    expect(emptyJson.json()).toMatchObject({ code: "invalid-request" });

    expect((await server.request({ method: "POST", url: "/api/disks/d1/wake" })).statusCode).toBe(202);
  });

  it("puts a disk to sleep, and refuses while a run or a browse holds it", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const { disks } = server.app.services;
    await disks.ensurePoolAwake("p-d1");

    const run = disks.leases.acquireRun("p-d1", { runId: "r1", keepAwake: false });
    const busy = await post("/api/disks/d1/sleep");
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: "run-active" });
    disks.leases.release(run);
    disks.leases.acquireBrowse("p-d1", { sessionId: "b1", onEnd: () => undefined });
    const browsing = await post("/api/disks/d1/sleep", {});
    expect(browsing.statusCode).toBe(409);
    expect(browsing.json()).toMatchObject({ code: "browse-open" });

    expect((await post("/api/disks/d1/sleep", { endBrowsing: true })).statusCode).toBe(202);
    await expect.poll(() => disks.state("d1").power).toBe("asleep");
    expect((await post("/api/disks/nope/sleep")).statusCode).toBe(404);
  });

  it("imports anyway only with the confirmation, and only where it applies", async () => {
    await start();
    seed("d1", "Photos");

    expect((await post("/api/pools/p-d1/import-anyway", {})).statusCode).toBe(400);
    expect((await post("/api/pools/p-d1/import-anyway", { confirmed: false })).statusCode).toBe(400);
    const refused = await post("/api/pools/p-d1/import-anyway", { confirmed: true });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "not-applicable" });
    const unknown = await post("/api/pools/nope/import-anyway", { confirmed: true });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: "not-found" });
  });

  it("checks the open-read-only body, and refuses a pool that isn't a stale mirror side or is unknown", async () => {
    await start();
    seed("d1", "Photos");

    expect((await post("/api/pools/p-d1/open-read-only", {})).statusCode).toBe(400);
    expect((await post("/api/pools/p-d1/open-read-only", { confirmed: false })).statusCode).toBe(400);
    const refused = await post("/api/pools/p-d1/open-read-only", { confirmed: true });
    expect([refused.statusCode, refused.json<{ code: string }>().code]).toEqual([409, "not-applicable"]);
    const unknown = await post("/api/pools/nope/open-read-only", { confirmed: true });
    expect([unknown.statusCode, unknown.json<{ code: string }>().code]).toEqual([404, "not-found"]);
  });

  it("shows a pool open read-only and refuses its wake and scrub with read-only", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", bound: true, blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], imported: true, readOnly: true, datasets: [] });
    await expect.poll(() => server.app.services.disks.getPool("p-d1")?.state).toBe("imported");

    const pool = await server.request({ method: "GET", url: "/api/pools/p-d1" });
    expect(poolDetailSchema.parse(pool.json())).toMatchObject({ readOnly: { otherDiskFound: false } });
    const wake = await post("/api/pools/p-d1/wake");
    expect([wake.statusCode, wake.json<{ code: string }>().code]).toEqual([409, "read-only"]);
    const scrub = await post("/api/pools/p-d1/scrub", { action: "start" });
    expect([scrub.statusCode, scrub.json<{ code: string }>().code]).toEqual([409, "read-only"]);
  });

  it("destroys an imported pool with its confirmation, and refuses a sleeping or unknown one", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const confirmation = { id: "7d3f0e8e-56a4-4a43-9d6f-0d4a4c1b2a11", typed: "pool-d1" };

    expect((await post("/api/pools/p-d1/destroy", {})).statusCode).toBe(400);
    const asleep = await post("/api/pools/p-d1/destroy", { confirmation });
    expect([asleep.statusCode, asleep.json<{ code: string }>().code]).toEqual([409, "asleep"]);
    const unknown = await post("/api/pools/nope/destroy", { confirmation });
    expect([unknown.statusCode, unknown.json<{ code: string }>().code]).toEqual([404, "not-found"]);

    await server.app.services.disks.wakePool("p-d1");
    const issued = await post("/api/confirmations", { operation: "pool.destroy", target: "pool-d1" });
    expect(issued.json()).toMatchObject({ phrase: "pool-d1", preview: { operation: "pool.destroy", pool: "pool-d1" } });
    const destroyed = await post("/api/pools/p-d1/destroy", { confirmation });
    expect([destroyed.statusCode, destroyed.json()]).toEqual([200, { disksForgotten: [{ id: "d1", label: "Photos" }] }]);
    expect((await server.request({ method: "GET", url: "/api/pools/p-d1" })).statusCode).toBe(404);
    expect((await server.request({ method: "GET", url: "/api/disks/d1" })).statusCode).toBe(404);
  });

  it("answers a failed destroy with 502", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    await server.app.services.disks.wakePool("p-d1");
    helper.hostFailsNext("pool.destroy", "pool is busy");

    const failed = await post("/api/pools/p-d1/destroy", {
      confirmation: { id: "7d3f0e8e-56a4-4a43-9d6f-0d4a4c1b2a11", typed: "pool-d1" },
    });
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "destroy-failed", message: "pool is busy" }]);
  });

  it("removes a disk, and answers each refusal and failure with its status", async () => {
    await start();
    seed("d1", "Photos");
    seed("d2", "Music");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    await server.app.services.disks.wakePool("p-d1");
    const detail = diskDetailSchema.parse((await server.request({ method: "GET", url: "/api/disks/d1" })).json());
    expect(detail.remove).toEqual({
      blocked: null,
      poolsRemoved: [{ id: "p-d1", name: "pool-d1", jobCount: 0 }],
      poolsKept: [],
      jobCount: 0,
    });

    const unknown = await post("/api/disks/nope/remove");
    expect([unknown.statusCode, unknown.json<{ code: string }>().code]).toEqual([404, "not-found"]);
    const lease = server.app.services.disks.leases.acquireRun("p-d1", { runId: "r1", keepAwake: false });
    const refused = await post("/api/disks/d1/remove");
    expect([refused.statusCode, refused.json<{ code: string }>().code]).toEqual([409, "run-active"]);
    server.app.services.disks.leases.release(lease);
    helper.failNext("pool.export", new HelperError("CommandFailed", "pool is busy"));
    const failed = await post("/api/disks/d1/remove");
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "export-failed", message: "pool is busy" }]);

    const removed = await post("/api/disks/d1/remove");
    expect([removed.statusCode, removed.json()]).toEqual([200, { poolsRemoved: [{ id: "p-d1", name: "pool-d1" }], poolsKept: [] }]);
    expect((await server.request({ method: "GET", url: "/api/disks/d1" })).statusCode).toBe(404);

    helper.setUnavailable(true);
    await expect.poll(() => server.app.services.disks.get("d2")?.state.problem?.code).toBe("helper-unavailable");
    const unavailable = await post("/api/disks/d2/remove");
    expect([unavailable.statusCode, unavailable.json<{ code: string }>().code]).toEqual([503, "helper-unavailable"]);
  });

  it("imports a pool in use elsewhere with force once confirmed", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], heldElsewhere: true, datasets: [] });
    setPoolProblem(server.app.database.db, "p-d1", { code: "pool-in-use-elsewhere", message: "held", at: new Date().toISOString() });

    expect((await post("/api/pools/p-d1/import-anyway", { confirmed: true })).statusCode).toBe(202);
    await expect.poll(() => server.app.services.disks.getPool("p-d1")?.state).toBe("imported");
    expect(helper.callsTo("pool.importForce")).toHaveLength(1);
  });

  it("wakes and sleeps a pool with a 202, and reports an unknown pool", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const { disks } = server.app.services;

    expect((await post("/api/pools/p-d1/wake")).statusCode).toBe(202);
    await expect.poll(() => disks.getPool("p-d1")?.state).toBe("imported");
    expect(disks.state("d1").power).toBe("awake");
    const unknown = await post("/api/pools/nope/wake");
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json()).toMatchObject({ code: "not-found" });

    const run = disks.leases.acquireRun("p-d1", { runId: "r1", keepAwake: false });
    const busy = await post("/api/pools/p-d1/sleep");
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: "run-active" });
    disks.leases.release(run);
    disks.leases.acquireBrowse("p-d1", { sessionId: "b1", onEnd: () => undefined });
    const browsing = await post("/api/pools/p-d1/sleep", {});
    expect(browsing.statusCode).toBe(409);
    expect(browsing.json()).toMatchObject({ code: "browse-open" });

    expect((await post("/api/pools/p-d1/sleep", { endBrowsing: true })).statusCode).toBe(202);
    await expect.poll(() => disks.getPool("p-d1")?.state).toBe("not-imported");
    await expect.poll(() => disks.state("d1").power).toBe("asleep");
    expect((await post("/api/pools/nope/sleep")).statusCode).toBe(404);
    expect((await post("/api/pools/p-d1/sleep", { colour: "red" })).statusCode).toBe(400);
  });

  it("shows a pool and its status, and answers 404 for an unknown one", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    await server.app.services.disks.ready;

    const pool = await server.request({ method: "GET", url: "/api/pools/p-d1" });
    expect(pool.statusCode).toBe(200);
    expect(poolDetailSchema.parse(pool.json())).toMatchObject({
      id: "p-d1",
      state: "not-imported",
      scan: null,
      createdAt: expect.any(String),
    });
    const asleep = await server.request({ method: "GET", url: "/api/pools/p-d1/status" });
    expect(asleep.statusCode).toBe(200);
    expect(asleep.json()).toEqual({ status: null });
    expect(helper.callsTo("pool.status")).toEqual([]);

    await server.app.services.disks.ensurePoolAwake("p-d1");
    const status = await server.request({ method: "GET", url: "/api/pools/p-d1/status" });
    expect(poolStatusResponseSchema.parse(status.json()).status).toMatchObject({ state: "online", members: [{ device: "sda" }] });

    for (const url of ["/api/pools/nope", "/api/pools/nope/status"]) {
      const missing = await server.request({ method: "GET", url });
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({ code: "not-found" });
    }
  });

  it("starts and stops a scrub with a 204, and refuses one on a pool asleep or resilvering", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const { disks } = server.app.services;
    await disks.ready;

    const asleep = await post("/api/pools/p-d1/scrub", { action: "start" });
    expect(asleep.statusCode).toBe(409);
    expect(asleep.json()).toMatchObject({ code: "asleep" });

    // Held by hand, so the Disk doesn't sleep when the scrub's lease ends.
    await disks.wakePool("p-d1");
    expect((await post("/api/pools/p-d1/scrub", { action: "start" })).statusCode).toBe(204);
    expect(disks.getPool("p-d1")?.leases.map((lease) => lease.kind)).toContain("upkeep");
    expect((await post("/api/pools/p-d1/scrub", { action: "stop" })).statusCode).toBe(204);
    expect(disks.getPool("p-d1")?.leases.map((lease) => lease.kind)).not.toContain("upkeep");

    helper.setScan("pool-d1", runningScan("resilver"));
    await expect.poll(async () => (await disks.poolStatus("p-d1"))?.scan?.kind).toBe("resilver");
    const resilvering = await post("/api/pools/p-d1/scrub", { action: "start" });
    expect(resilvering.statusCode).toBe(409);
    expect(resilvering.json()).toMatchObject({ code: "resilvering" });

    expect((await post("/api/pools/nope/scrub", { action: "start" })).statusCode).toBe(404);
    expect((await post("/api/pools/p-d1/scrub", { action: "pause" })).statusCode).toBe(400);
  });

  it("exports a pool with a 202, and refuses with a 409 as the contract says", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const { disks } = server.app.services;
    await disks.ready;

    const notImported = await post("/api/pools/p-d1/export");
    expect(notImported.statusCode).toBe(409);
    expect(notImported.json()).toMatchObject({ code: "not-applicable" });

    await disks.ensurePoolAwake("p-d1");
    const run = disks.leases.acquireRun("p-d1", { runId: "r1", keepAwake: false });
    expect((await post("/api/pools/p-d1/export")).json()).toMatchObject({ code: "run-active" });
    disks.leases.release(run);
    disks.leases.acquireBrowse("p-d1", { sessionId: "b1", onEnd: () => undefined });
    expect((await post("/api/pools/p-d1/export")).json()).toMatchObject({ code: "browse-open" });
    await disks.scrubPool("p-d1", "start");
    const scrubbing = await post("/api/pools/p-d1/export", { endBrowsing: true });
    expect(scrubbing.statusCode).toBe(409);
    expect(scrubbing.json()).toMatchObject({ code: "scrub-running" });
    const sleeping = await post("/api/pools/p-d1/sleep", { endBrowsing: true });
    expect(sleeping.statusCode).toBe(409);
    expect(sleeping.json()).toMatchObject({ code: "scrub-running" });

    expect((await post("/api/pools/p-d1/export", { endBrowsing: true, stopScrub: true })).statusCode).toBe(202);
    await expect.poll(() => disks.getPool("p-d1")?.state).toBe("not-imported");
    expect((await post("/api/pools/nope/export")).statusCode).toBe(404);
    expect((await post("/api/pools/p-d1/export", { colour: "red" })).statusCode).toBe(400);
  });

  it("refuses a disk's sleep during a resilver", async () => {
    await start();
    seed("d1", "Photos");
    usb.addDevice({ busId: "2-d1", vendor: "0781", product: "5583", serial: "S-d1", blockDevices: ["sda"] });
    zfsHost.addPool({ name: "pool-d1", guid: "guid-d1", devices: ["sda"], datasets: [] });
    const { disks } = server.app.services;
    await disks.ensurePoolAwake("p-d1");
    helper.setScan("pool-d1", runningScan("resilver"));
    await expect.poll(async () => (await disks.poolStatus("p-d1"))?.scan?.kind).toBe("resilver");

    const refused = await post("/api/disks/d1/sleep", { stopScrub: true });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "resilvering" });
  });

  it("confirms a port only for a candidate", async () => {
    await start();
    seed("d1", "Photos");

    expect((await post("/api/disks/d1/confirm-port", {})).statusCode).toBe(400);
    const refused = await post("/api/disks/d1/confirm-port", { busId: "7-7" });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "not-applicable" });
    expect((await post("/api/disks/nope/confirm-port", { busId: "7-7" })).statusCode).toBe(404);
  });
});

describe("GET /api/disks/events", () => {
  it("sends a snapshot per disk, then each change and addition, with heartbeats and no ids", async () => {
    await start({ heartbeatMs: 15 });
    seed("d1", "Photos");
    seed("d2", "Music");
    const streaming = server.request({ method: "GET", url: "/api/disks/events" });
    await new Promise((resolve) => setTimeout(resolve, 60));
    server.app.services.disks.updateSettings("d1", { label: "Pics" });
    await new Promise((resolve) => setTimeout(resolve, 60));

    await server.app.close();
    const response = await streaming;

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/event-stream");
    expect(response.headers["cache-control"]).toBe("no-cache");
    expect(response.headers["x-accel-buffering"]).toBe("no");
    const body = response.payload;
    expect(body).not.toMatch(/^id:/m);
    expect(body).toContain(": heartbeat");
    const events = body
      .split("\n\n")
      .map((block) => block.split("\n").filter((line) => line.startsWith("event:") || line.startsWith("data:")))
      .filter((lines) => lines.length === 2)
      .map(([name, data]) => ({
        name: name?.slice(7),
        data: diskStateEventSchema.parse(JSON.parse(data?.slice(6) ?? "null")),
      }));
    expect(events.every((event) => event.name === "disk.state" && event.data.type === "disk.state")).toBe(true);
    expect(
      events
        .slice(0, 2)
        .map((event) => event.data.disk.label)
        .toSorted(),
    ).toEqual(["Music", "Photos"]);
    expect(events.slice(2).some((event) => event.data.disk.label === "Pics")).toBe(true);
  });
});
