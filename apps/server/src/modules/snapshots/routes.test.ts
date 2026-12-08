import {
  datasetListSchema,
  removalPreviewSchema,
  retentionPreviewSchema,
  retentionSettingsSchema,
  snapshotActionResultsSchema,
  snapshotListSchema,
  snapshotSummarySchema,
} from "@notlost/contracts";
import { insertDisk } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { createFakeHelperClient, type FakeHelperClient } from "../disks/testing.ts";

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

beforeEach(async () => {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
});

afterEach(async () => {
  await server.app.close();
});

/** A disk the server knows, with the dataset `data`, awake with its pool imported unless `awake` is false. */
async function disk(id: string, options: { readonly awake?: boolean } = {}): Promise<void> {
  const awake = options.awake !== false;
  usb.addDevice({ busId: `2-${id}`, vendor: "0781", product: "5583", serial: `S-${id}`, bound: awake, blockDevices: [`sd-${id}`] });
  const poolGuid = zfsHost.addPool({ name: `pool-${id}`, imported: awake, devices: [`sd-${id}`], datasets: [{ name: "data" }] });
  insertDisk(
    server.app.database.db,
    {
      id,
      label: `Disk ${id}`,
      usbVendor: "0781",
      usbProduct: "5583",
      usbSerial: `S-${id}`,
      usbPort: `2-${id}`,
      usbModel: null,
      sizeBytes: null,
      poolName: `pool-${id}`,
      poolGuid,
    },
    new Date().toISOString(),
  );
  await vi.waitFor(() => {
    expect(server.app.services.disks.state(id).power).toBe(awake ? "awake" : "asleep");
  });
}

const get = (url: string) => server.request({ method: "GET", url });
const post = (url: string, payload: object) => server.request({ method: "POST", url, payload });
const put = (url: string, payload: object) => server.request({ method: "PUT", url, payload });

describe("the snapshot routes", () => {
  it("need a session and the same origin", async () => {
    expect((await get("/api/disks/d1/snapshots")).statusCode).toBe(401);
    expect((await get("/api/disks/d1/retention")).statusCode).toBe(401);
    await server.signIn();
    const crossSite = await server.request({
      method: "POST",
      url: "/api/disks/d1/snapshots",
      payload: {},
      headers: { origin: "http://evil.test" },
    });
    expect(crossSite.statusCode).toBe(403);
  });

  describe("signed in", () => {
    beforeEach(async () => {
      await server.signIn();
    });

    it("list datasets, take, list, preview, protect, unprotect and remove a snapshot", async () => {
      await disk("d1");

      const datasets = await get("/api/disks/d1/datasets");
      expect(datasets.statusCode).toBe(200);
      expect(datasetListSchema.parse(datasets.json()).datasets.map((one) => [one.name, one.path])).toEqual([
        ["pool-d1", ""],
        ["pool-d1/data", "data"],
      ]);

      const created = await post("/api/disks/d1/snapshots", { dataset: "pool-d1/data", label: " Before " });
      expect(created.statusCode).toBe(201);
      const summary = snapshotSummarySchema.parse(created.json());
      expect(summary).toMatchObject({ kind: "manual", label: "Before", datasets: ["pool-d1/data"] });
      const names = { names: [summary.name] };

      const list = await get("/api/disks/d1/snapshots");
      expect(list.statusCode).toBe(200);
      expect(snapshotListSchema.parse(list.json())).toMatchObject({ scope: { dataset: null }, snapshots: [{ name: summary.name }] });
      const scoped = await get("/api/disks/d1/snapshots?dataset=pool-d1");
      expect(snapshotListSchema.parse(scoped.json())).toEqual({ scope: { dataset: "pool-d1" }, snapshots: [] });
      expect(snapshotListSchema.parse((await get("/api/disks/d1/snapshots?dataset=")).json()).scope).toEqual({ dataset: null });

      const protect = await post("/api/disks/d1/snapshots/protect", names);
      expect(protect.statusCode).toBe(200);
      expect(snapshotActionResultsSchema.parse(protect.json()).results).toEqual([
        { dataset: "pool-d1/data", name: summary.name, ok: true, message: null },
      ]);
      const preview = await post("/api/disks/d1/snapshots/removal-preview", names);
      expect(preview.statusCode).toBe(200);
      expect(removalPreviewSchema.parse(preview.json()).refused).toMatchObject([
        { dataset: "pool-d1/data", name: summary.name, reason: "protected" },
      ]);
      expect((await post("/api/disks/d1/snapshots/unprotect", names)).statusCode).toBe(200);

      const removed = await post("/api/disks/d1/snapshots/remove", { dataset: "pool-d1/data", ...names });
      expect(removed.statusCode).toBe(200);
      expect(snapshotActionResultsSchema.parse(removed.json()).results).toEqual([
        { dataset: "pool-d1/data", name: summary.name, ok: true, message: null },
      ]);
      expect(server.app.services.audit.list({ page: 1 }).entries.map((entry) => entry.action)).toEqual([
        "snapshot-remove",
        "snapshot-unprotect",
        "snapshot-protect",
      ]);
    });

    it("answer 409 confirmation-required for an Other snapshot without confirmOther", async () => {
      await disk("d1");
      zfsHost.addSnapshot({ dataset: "pool-d1/data", name: "autosnap_2026-03-01_daily" });
      const names = { names: ["autosnap_2026-03-01_daily"] };

      const refused = await post("/api/disks/d1/snapshots/remove", names);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ code: "confirmation-required" });
      expect(removalPreviewSchema.parse((await post("/api/disks/d1/snapshots/removal-preview", names)).json()).others).toEqual([
        "autosnap_2026-03-01_daily",
      ]);
      const removed = await post("/api/disks/d1/snapshots/remove", { ...names, confirmOther: true });
      expect(snapshotActionResultsSchema.parse(removed.json()).results).toMatchObject([{ ok: true }]);
    });

    it("answer 404 for an unknown disk", async () => {
      for (const response of [
        await get("/api/disks/nope/datasets"),
        await get("/api/disks/nope/snapshots"),
        await post("/api/disks/nope/snapshots", { dataset: "pool" }),
        await post("/api/disks/nope/snapshots/remove", { names: ["notlost-x"] }),
        await get("/api/disks/nope/retention"),
        await put("/api/disks/nope/retention", { days: 1, weeks: 1, months: 1, years: 0 }),
        await put("/api/disks/nope/retention/dataset", { dataset: "pool/data", policy: null }),
        await post("/api/disks/nope/retention/preview", { policy: { days: 1, weeks: 1, months: 1, years: 0 } }),
      ]) {
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({ code: "not-found" });
      }
    });

    it("answer 404 dataset-not-found and 400 root-dataset", async () => {
      await disk("d1");
      for (const response of [
        await get("/api/disks/d1/snapshots?dataset=pool-d1/nope"),
        await post("/api/disks/d1/snapshots", { dataset: "pool-d1/nope" }),
        await post("/api/disks/d1/snapshots/protect", { dataset: "pool-d1/nope", names: ["notlost-x"] }),
        await put("/api/disks/d1/retention/dataset", { dataset: "pool-d1/nope", policy: null }),
      ]) {
        expect(response.statusCode).toBe(404);
        expect(response.json()).toMatchObject({ code: "dataset-not-found" });
      }
      const root = await put("/api/disks/d1/retention/dataset", { dataset: "pool-d1", policy: null });
      expect(root.statusCode).toBe(400);
      expect(root.json()).toMatchObject({ code: "root-dataset" });
    });

    it("answer 400 for a request that fails validation", async () => {
      await disk("d1");
      const invalid = [
        await post("/api/disks/d1/snapshots", { dataset: "pool-d1", label: "a".repeat(201) }),
        await post("/api/disks/d1/snapshots", { dataset: "pool-d1", label: "bell\u0007" }),
        await post("/api/disks/d1/snapshots", { label: "no dataset" }),
        await post("/api/disks/d1/snapshots", { dataset: "pool-d1", name: "mine" }),
        await post("/api/disks/d1/snapshots/remove", { names: [] }),
        await post("/api/disks/d1/snapshots/remove", { names: Array.from({ length: 501 }, (_, i) => `notlost-${i}`) }),
        await post("/api/disks/d1/snapshots/protect", { names: ["has space"] }),
        await put("/api/disks/d1/retention", { days: 1000, weeks: 4, months: 6, years: 0 }),
        await put("/api/disks/d1/retention", { days: -1, weeks: 4, months: 6, years: 0 }),
        await put("/api/disks/d1/retention", { days: 1.5, weeks: 4, months: 6, years: 0 }),
        await put("/api/disks/d1/retention", { days: 7, weeks: 4, months: 6 }),
        await put("/api/disks/d1/retention", { days: 0, weeks: 0, months: 0, years: 0, confirmLowering: true }),
        await put("/api/disks/d1/retention/dataset", { dataset: "pool-d1/data" }),
        await post("/api/disks/d1/retention/preview", { policy: { days: 0, weeks: 0, months: 0, years: 0 } }),
      ];
      for (const response of invalid) {
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: "invalid-request", message: expect.any(String) });
      }
      expect(helper.callsTo("zfs.snapshot")).toEqual([]);
    });

    it("answer 409 for a sleeping disk, a busy one and a lowered count without confirmation", async () => {
      await disk("d1", { awake: false });
      await disk("d2");

      const asleep = await post("/api/disks/d1/snapshots", { dataset: "pool-d1" });
      expect(asleep.statusCode).toBe(409);
      expect(asleep.json()).toMatchObject({ code: "asleep" });
      expect((await get("/api/disks/d1/snapshots")).json()).toMatchObject({ code: "asleep" });
      expect((await get("/api/disks/d1/datasets")).json()).toMatchObject({ code: "asleep" });
      expect((await put("/api/disks/d1/retention/dataset", { dataset: "pool-d1/data", policy: null })).json()).toMatchObject({
        code: "asleep",
      });
      const preview = await post("/api/disks/d1/retention/preview", { policy: { days: 1, weeks: 0, months: 0, years: 0 } });
      expect(preview.statusCode).toBe(200);
      expect(retentionPreviewSchema.parse(preview.json())).toEqual({ available: false });

      helper.failNext("zfs.snapshot", new HelperError("Busy", "Pool pool-d2 is in use."));
      const busy = await post("/api/disks/d2/snapshots", { dataset: "pool-d2" });
      expect(busy.statusCode).toBe(409);
      expect(busy.json()).toMatchObject({ code: "disk-busy" });

      helper.failNext("zfs.listSnapshots", new HelperError("NotFound", "Pool pool-d2 is not imported."));
      const gone = await get("/api/disks/d2/snapshots");
      expect(gone.statusCode).toBe(409);
      expect(gone.json()).toMatchObject({ code: "asleep" });

      const lowered = await put("/api/disks/d1/retention", { days: 6, weeks: 4, months: 6, years: 0 });
      expect(lowered.statusCode).toBe(409);
      expect(lowered.json()).toMatchObject({ code: "confirmation-required" });
      const loweredDataset = await put("/api/disks/d2/retention/dataset", {
        dataset: "pool-d2/data",
        policy: { days: 6, weeks: 4, months: 6, years: 0 },
      });
      expect(loweredDataset.statusCode).toBe(409);
      expect(loweredDataset.json()).toMatchObject({ code: "confirmation-required" });
    });

    it("answer 502 for a ZFS failure and 503 when the helper is gone", async () => {
      await disk("d1");

      helper.failNext("zfs.snapshot", new HelperError("CommandFailed", "cannot create snapshot: out of space"));
      const failed = await post("/api/disks/d1/snapshots", { dataset: "pool-d1" });
      expect(failed.statusCode).toBe(502);
      expect(failed.json()).toEqual({ code: "zfs-failed", message: "cannot create snapshot: out of space" });

      helper.failNext("zfs.listSnapshots", new HelperUnavailable("The helper is down."));
      const unavailable = await get("/api/disks/d1/snapshots");
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toMatchObject({ code: "helper-unavailable" });
    });

    it("read, save and preview the retention, the disk's and a dataset's", async () => {
      await disk("d1");

      expect((await get("/api/disks/d1/retention")).json()).toEqual({ disk: { days: 7, weeks: 4, months: 6, years: 0 }, datasets: [] });
      const saved = await put("/api/disks/d1/retention", { days: 3, weeks: 0, months: 1, years: 2, confirmLowering: true });
      expect(saved.statusCode).toBe(200);
      expect(saved.json()).toEqual({ disk: { days: 3, weeks: 0, months: 1, years: 2 }, datasets: [] });
      const own = await put("/api/disks/d1/retention/dataset", {
        dataset: "pool-d1/data",
        policy: { days: 5, weeks: 0, months: 1, years: 2 },
      });
      expect(own.statusCode).toBe(200);
      const settings = {
        disk: { days: 3, weeks: 0, months: 1, years: 2 },
        datasets: [{ path: "data", policy: { days: 5, weeks: 0, months: 1, years: 2 } }],
      };
      expect(own.json()).toEqual(settings);
      expect(retentionSettingsSchema.parse((await get("/api/disks/d1/retention")).json())).toEqual(settings);

      const preview = await post("/api/disks/d1/retention/preview", { dataset: "pool-d1/data", policy: null });
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toEqual({ available: true, wouldRemove: [], reclaimBytes: 0 });
    });
  });
});
