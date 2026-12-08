import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "../disks/testing.ts";

const MiB = 1024 * 1024;

let server: TestServer;
let helper: FakeHelperClient;

beforeEach(async () => {
  const usb = new FakeUsbPort();
  const zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  await server.signIn();
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sdb"] });
  const guid = zfsHost.addPool({
    name: "tank",
    imported: true,
    devices: ["sdb"],
    datasets: [{ name: "docs" }, { name: "vm", type: "zvol", sizeBytes: 8 * MiB }],
  });
  seedDisk(server.app.database.db, { id: "d1", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  await vi.waitFor(() => {
    if (server.app.services.disks.state("d1").power !== "awake") throw new Error("The disk is not awake yet.");
  });
});

afterEach(async () => {
  await server.app.close();
});

const post = (url: string, payload: object) => server.request({ method: "POST", url, payload });
const CONFIRMATION = { id: "8b0f6c1e-2f0a-4c55-9a3e-0d1c2b3a4f5e", typed: "tank/vm" };

describe("the zvol routes' answers", () => {
  it("need a session", async () => {
    for (const [url, payload] of [
      ["/api/pools/p1/zvols", { name: "tank/new", sizeBytes: MiB, sparse: false }],
      ["/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB }],
      ["/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation: CONFIRMATION }],
    ] as const) {
      expect((await server.request({ method: "POST", url, payload, headers: { cookie: "" } })).statusCode).toBe(401);
    }
  });

  it("create, grow and destroy with 204", async () => {
    expect((await post("/api/pools/p1/zvols", { name: "tank/docs/disk", sizeBytes: MiB, sparse: true })).statusCode).toBe(204);
    expect((await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB })).statusCode).toBe(204);
    expect((await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation: CONFIRMATION })).statusCode).toBe(204);
  });

  it("map each refusal and failure to its status and code", async () => {
    const cases: [Error, number, string][] = [
      [new HelperError("NotAllowed", "in use", { reason: "target-in-use" }), 409, "target-in-use"],
      [new HelperError("NotAllowed", "system", { reason: "target-system" }), 409, "target-system"],
      [new HelperError("NotAllowed", "not a known disk's"), 409, "target-system"],
      [new HelperError("NotAllowed", "a filesystem", { reason: "not-a-zvol" }), 409, "not-a-zvol"],
      [new HelperError("NotAllowed", "mismatch", { reason: "confirmation-mismatch" }), 409, "confirmation-mismatch"],
      [new HelperError("NotAllowed", "expired", { reason: "confirmation-expired" }), 409, "confirmation-expired"],
      [new HelperError("NotAllowed", "stale", { reason: "confirmation-stale" }), 409, "confirmation-stale"],
      [new HelperError("NotAllowed", "required", { reason: "confirmation-required" }), 409, "confirmation-required"],
      [new HelperError("Busy", "Pool tank is in use."), 409, "busy"],
      [new HelperError("NotFound", "Dataset tank/vm does not exist."), 404, "not-found"],
      [new HelperError("NotFound", "Pool tank is not imported."), 409, "asleep"],
      [new HelperError("CommandFailed", "cannot destroy 'tank/vm': dataset is busy"), 502, "zfs-failed"],
      [new HelperUnavailable("down"), 503, "helper-unavailable"],
    ];
    for (const [error, status, code] of cases) {
      helper.failNext("zvol.destroy", error);
      const response = await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation: CONFIRMATION });
      expect([response.statusCode, response.json()]).toEqual([status, { code, message: expect.any(String) }]);
    }
    for (const [error, code] of [
      [new HelperError("NotAllowed", "same", { reason: "same-size" }), "same-size"],
      [new HelperError("NotAllowed", "size", { reason: "invalid-size" }), "invalid-size"],
    ] as const) {
      helper.failNext("zvol.resize", error);
      const response = await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB });
      expect([response.statusCode, response.json()]).toEqual([409, { code, message: expect.any(String) }]);
    }
    const taken = await post("/api/pools/p1/zvols", { name: "tank/vm", sizeBytes: MiB, sparse: false });
    expect([taken.statusCode, taken.json()]).toEqual([409, { code: "name-taken", message: "tank/vm already exists." }]);
    const size = await post("/api/pools/p1/zvols", { name: "tank/new", sizeBytes: MiB + 1, sparse: false });
    expect([size.statusCode, size.json<{ code: string }>().code]).toEqual([409, "invalid-size"]);
  });

  it("answer an out-of-space failure with 502 and the host's message", async () => {
    const response = await post("/api/pools/p1/zvols", { name: "tank/huge", sizeBytes: 2 ** 50, sparse: false });
    expect([response.statusCode, response.json()]).toEqual([
      502,
      { code: "zfs-failed", message: "cannot create 'tank/huge': out of space" },
    ]);
  });

  it("refuse a shrink or destroy while the Pool is browsed, never a grow, and an unknown Pool with 404", async () => {
    server.app.services.disks.leases.acquireBrowse("p1", { sessionId: "s1", onEnd: () => undefined });
    const browsed = await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation: CONFIRMATION });
    expect([browsed.statusCode, browsed.json()]).toEqual([409, { code: "browse-open", message: "Someone is browsing this pool." }]);
    const shrink = await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION });
    expect([shrink.statusCode, shrink.json<{ code: string }>().code]).toEqual([409, "browse-open"]);
    expect((await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB })).statusCode).toBe(204);
    const unknown = await post("/api/pools/p9/zvols", { name: "tank/x", sizeBytes: MiB, sparse: false });
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { code: "not-found", message: "There is no such pool." }]);
    expect(helper.callsTo("zvol.destroy")).toEqual([]);
  });

  it("refuse a body outside the contract", async () => {
    for (const [url, payload] of [
      ["/api/pools/p1/zvols", { name: "tank/new", sizeBytes: MiB }],
      ["/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: -1 }],
      ["/api/pools/p1/zvols/destroy", { zvol: "tank/vm" }],
    ] as const) {
      const response = await post(url, payload);
      expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([400, "invalid-request"]);
    }
  });
});
