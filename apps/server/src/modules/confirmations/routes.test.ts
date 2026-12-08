import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";
import { createFakeHelperClient, type FakeHelperClient } from "../disks/testing.ts";

const MiB = 1024 * 1024;

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

beforeEach(async () => {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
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

const issue = (target = "tank/docs") =>
  server.request({ method: "POST", url: "/api/confirmations", payload: { operation: "dataset.destroy", target } });

const post = (payload: object) => server.request({ method: "POST", url: "/api/confirmations", payload });

describe("POST /api/confirmations", () => {
  it("answers the helper's confirmation", async () => {
    const response = await issue();

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      confirmationId: expect.any(String),
      phrase: "tank/docs",
      preview: {
        operation: "dataset.destroy",
        dataset: "tank/docs",
        goes: { datasets: ["tank/docs"], zvols: [], snapshots: [] },
        reclaimBytes: 0,
      },
      expiresAt: expect.any(String),
    });
    expect(helper.callsTo("confirmation.issue")).toEqual([`confirmation.issue {"operation":"dataset.destroy","target":"tank/docs"}`]);
  });

  it("maps the helper's refusals to the API's codes", async () => {
    const cases: [Error, number, string][] = [
      [new HelperError("NotAllowed", "in use", { reason: "target-in-use" }), 409, "target-in-use"],
      [new HelperError("NotAllowed", "system", { reason: "target-system" }), 409, "target-system"],
      [new HelperError("NotAllowed", "not a known disk's"), 409, "target-system"],
      [new HelperError("NotAllowed", "root", { reason: "root-dataset" }), 409, "root-dataset"],
      [new HelperError("Busy", "Pool tank is in use."), 409, "busy"],
      [new HelperError("NotFound", "Dataset tank/docs does not exist."), 404, "not-found"],
      [new HelperError("NotFound", "Pool tank is not imported."), 409, "asleep"],
      [new HelperError("CommandFailed", "cannot destroy: filesystem has dependent clones"), 502, "zfs-failed"],
      [new HelperUnavailable("down"), 503, "helper-unavailable"],
    ];
    for (const [error, status, code] of cases) {
      helper.failNext("confirmation.issue", error);
      const response = await issue();
      expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([status, code]);
    }
  });

  it("refuses a target in no Pool of NotLost's, or in one that isn't imported, without asking the helper", async () => {
    const unknown = await issue("other/docs");
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { code: "not-found", message: "There is no pool other." }]);

    usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", bound: false, blockDevices: ["sdc"] });
    const guid = zfsHost.addPool({ name: "sleepy", imported: false, devices: ["sdc"] });
    seedDisk(server.app.database.db, { id: "d2", serial: "S2", busId: "2-2", poolName: "sleepy", guid, poolId: "p2" });
    const asleep = await issue("sleepy/docs");
    expect([asleep.statusCode, asleep.json()]).toEqual([409, { code: "asleep", message: "Pool sleepy is not imported." }]);
    expect(helper.callsTo("confirmation.issue")).toEqual([]);
  });

  it("issues a zvol destroy's and a zvol shrink's confirmation, passing the size on", async () => {
    zfsHost.addDataset("tank", { name: "vm", type: "zvol", sizeBytes: 8 * MiB });

    const destroy = await post({ operation: "zvol.destroy", target: "tank/vm" });
    expect([destroy.statusCode, destroy.json()]).toEqual([
      200,
      expect.objectContaining({
        phrase: "tank/vm",
        preview: { operation: "zvol.destroy", zvol: "tank/vm", snapshots: [], reclaimBytes: 0 },
      }),
    ]);
    const shrink = await post({ operation: "zvol.resize", target: "tank/vm", sizeBytes: 4 * MiB });
    expect([shrink.statusCode, shrink.json()]).toEqual([
      200,
      expect.objectContaining({
        preview: { operation: "zvol.resize", zvol: "tank/vm", sizeBytesNow: 8 * MiB, sizeBytesAfter: 4 * MiB, bytesLost: 4 * MiB },
      }),
    ]);
    expect(helper.callsTo("confirmation.issue")).toEqual([
      `confirmation.issue {"operation":"zvol.destroy","target":"tank/vm"}`,
      `confirmation.issue {"operation":"zvol.resize","target":"tank/vm","sizeBytes":${4 * MiB}}`,
    ]);
  });

  it("maps a zvol's refusals, and refuses a sleeping or unknown Pool for the zvol operations without asking the helper", async () => {
    for (const reason of ["not-a-zvol", "invalid-size", "same-size"] as const) {
      helper.failNext("confirmation.issue", new HelperError("NotAllowed", "Refused.", { reason }));
      const response = await post({ operation: "zvol.resize", target: "tank/vm", sizeBytes: 4 * MiB });
      expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([409, reason]);
    }
    const calls = helper.callsTo("confirmation.issue").length;

    usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", bound: false, blockDevices: ["sdc"] });
    const guid = zfsHost.addPool({ name: "sleepy", imported: false, devices: ["sdc"] });
    seedDisk(server.app.database.db, { id: "d2", serial: "S2", busId: "2-2", poolName: "sleepy", guid, poolId: "p2" });
    const asleep = await post({ operation: "zvol.destroy", target: "sleepy/vm" });
    expect([asleep.statusCode, asleep.json()]).toEqual([409, { code: "asleep", message: "Pool sleepy is not imported." }]);
    const resizeAsleep = await post({ operation: "zvol.resize", target: "sleepy/vm", sizeBytes: MiB });
    expect(resizeAsleep.json<{ code: string }>().code).toBe("asleep");
    const unknown = await post({ operation: "zvol.resize", target: "other/vm", sizeBytes: MiB });
    expect([unknown.statusCode, unknown.json<{ code: string }>().code]).toEqual([404, "not-found"]);
    expect(helper.callsTo("confirmation.issue")).toHaveLength(calls);
    const noSize = await post({ operation: "zvol.resize", target: "tank/vm" });
    expect([noSize.statusCode, noSize.json<{ code: string }>().code]).toEqual([400, "invalid-request"]);
  });

  it("refuses a body outside the contract", async () => {
    const response = await server.request({ method: "POST", url: "/api/confirmations", payload: { operation: "dataset.destroy" } });
    expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([400, "invalid-request"]);
  });
});
