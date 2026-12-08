import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "../disks/testing.ts";

let server: TestServer;
let helper: FakeHelperClient;

beforeEach(async () => {
  const usb = new FakeUsbPort();
  const zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  await server.signIn();
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sdb"] });
  const guid = zfsHost.addPool({ name: "tank", imported: true, devices: ["sdb"], datasets: [{ name: "docs" }] });
  seedDisk(server.app.database.db, { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  await vi.waitFor(() => {
    if (server.app.services.disks.state("d1").power !== "awake") throw new Error("The disk is not awake yet.");
  });
});

afterEach(async () => {
  await server.app.close();
});

const post = (url: string, payload: object) => server.request({ method: "POST", url, payload });
const CONFIRMATION = { id: "8b0f6c1e-2f0a-4c55-9a3e-0d1c2b3a4f5e", typed: "tank/docs" };

describe("the dataset routes' answers", () => {
  it("map each refusal and failure to its status and code", async () => {
    const cases: [Error, number, string][] = [
      [new HelperError("NotAllowed", "taken", { reason: "name-taken" }), 409, "name-taken"],
      [new HelperError("NotAllowed", "files", { reason: "folder-not-empty" }), 409, "folder-not-empty"],
      [new HelperError("NotAllowed", "mounted", { reason: "target-in-use" }), 409, "target-in-use"],
      [new HelperError("NotAllowed", "root", { reason: "root-dataset" }), 409, "root-dataset"],
      [new HelperError("NotAllowed", "expired", { reason: "confirmation-expired" }), 409, "confirmation-expired"],
      [new HelperError("NotAllowed", "stale", { reason: "confirmation-stale" }), 409, "confirmation-stale"],
      [new HelperError("NotAllowed", "required", { reason: "confirmation-required" }), 409, "confirmation-required"],
      [new HelperError("Busy", "Pool tank is in use."), 409, "busy"],
      [new HelperError("InvalidArguments", "below itself"), 409, "invalid-name"],
      [new HelperError("NotFound", "Dataset tank/docs does not exist."), 404, "not-found"],
      [new HelperError("NotFound", "Pool tank is not imported."), 409, "asleep"],
      [new HelperError("CommandFailed", "cannot destroy 'tank/docs': dataset is busy"), 502, "zfs-failed"],
      [new HelperError("TimedOut", "took too long"), 502, "zfs-failed"],
      [new HelperUnavailable("down"), 503, "helper-unavailable"],
    ];
    for (const [error, status, code] of cases) {
      helper.failNext("dataset.destroy", error);
      const response = await post("/api/pools/p1/datasets/destroy", { dataset: "tank/docs", confirmation: CONFIRMATION });
      expect([response.statusCode, response.json()]).toEqual([status, { code, message: expect.any(String) }]);
    }
    // The fake host's own refusal, without the helper's checks: a host failure.
    const hostRefusal = await post("/api/pools/p1/datasets/rename", { dataset: "tank/docs", newName: "tank" });
    expect([hostRefusal.statusCode, hostRefusal.json()]).toEqual([502, expect.objectContaining({ code: "zfs-failed" })]);
  });

  it("refuse a run copying into the Pool and an open browse with 409, and an unknown Pool with 404", async () => {
    server.app.services.disks.leases.acquireBrowse("p1", { sessionId: "s1", onEnd: () => undefined });
    const browsed = await post("/api/pools/p1/datasets/destroy", { dataset: "tank/docs", confirmation: CONFIRMATION });
    expect([browsed.statusCode, browsed.json()]).toEqual([409, { code: "browse-open", message: "Someone is browsing this pool." }]);
    const unknown = await post("/api/pools/p9/datasets/rename", { dataset: "tank/docs", newName: "tank/x" });
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { code: "not-found", message: "There is no such pool." }]);
    expect(helper.callsTo("dataset.destroy")).toEqual([]);
  });

  it("write the property a refusal or failure is about into the body", async () => {
    const changes = { dataset: "tank/docs", changes: { reservationBytes: 1000 } };
    helper.failNext("dataset.setProperties", new HelperError("CommandFailed", "out of space", { property: "reservationBytes" }));
    const failed = await post("/api/pools/p1/datasets/properties", changes);
    expect([failed.statusCode, failed.json()]).toEqual([
      502,
      { code: "zfs-failed", message: "out of space", property: "reservationBytes" },
    ]);
    helper.failNext("dataset.setProperties", new HelperError("NotAllowed", "in use", { reason: "target-in-use" }));
    const refused = await post("/api/pools/p1/datasets/properties", changes);
    expect([refused.statusCode, refused.json()]).toEqual([409, { code: "target-in-use", message: "in use" }]);
  });

  it("refuse a mountpoint change during a browse, and answer a compression change", async () => {
    server.app.services.disks.leases.acquireBrowse("p1", { sessionId: "s1", onEnd: () => undefined });
    const moved = await post("/api/pools/p1/datasets/properties", { dataset: "tank/docs", changes: { mountpoint: "/srv/docs" } });
    expect([moved.statusCode, moved.json()]).toEqual([409, { code: "browse-open", message: "Someone is browsing this pool." }]);
    const compressed = await post("/api/pools/p1/datasets/properties", { dataset: "tank/docs", changes: { compression: "lz4" } });
    expect([compressed.statusCode, compressed.json()]).toEqual([200, expect.objectContaining({ type: "filesystem" })]);
  });

  it("refuse a body outside the contract", async () => {
    const response = await post("/api/pools/p1/datasets/destroy", { dataset: "tank/docs" });
    expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([400, "invalid-request"]);
  });
});
