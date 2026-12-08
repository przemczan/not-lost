import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auditEntries, listDatasetRetention, saveDatasetRetention } from "@notlost/core";
import { relocateMountpoints, startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";

const NOW = "2026-12-08T10:00:00.000Z";
const MiB = 1024 * 1024;
const policy = { days: 1, weeks: 0, months: 0, years: 0 };

let tmpDir: string;
let helper: TestHelper;
let server: TestServer;

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  helper = await startTestHelper({ tmpDir });
  relocateMountpoints(helper.fakes, join(tmpDir, "pools"));
  server = await startTestServer({
    databasePath: helper.host.databasePath,
    helper: createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 }),
    diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 },
  });
});

afterEach(async () => {
  await server.app.close();
  await helper.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

/** The Pool `p1` (`tank`) on Disk `d1` labelled Photos, imported, with `docs` and the 8 MiB zvol `vm`; `p2` (`sleepy`) asleep. */
async function pools(): Promise<void> {
  const { usb, zfsHost } = helper.fakes;
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sdb"] });
  const guid = zfsHost.addPool({
    name: "tank",
    imported: true,
    devices: ["sdb"],
    datasets: [{ name: "docs" }, { name: "vm", type: "zvol", sizeBytes: 8 * MiB, usedBytes: 3000 }],
  });
  seedDisk(server.app.database.db, { id: "d1", label: "Photos", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", bound: false, blockDevices: ["sdc"] });
  const sleepy = zfsHost.addPool({ name: "sleepy", imported: false, devices: ["sdc"], datasets: [{ name: "docs" }] });
  seedDisk(server.app.database.db, { id: "d2", serial: "S2", busId: "2-2", poolName: "sleepy", guid: sleepy, poolId: "p2" });
  await vi.waitFor(() => {
    expect(server.app.services.disks.state("d1").power).toBe("awake");
    expect(server.app.services.disks.state("d2").power).toBe("asleep");
  });
  for (const path of ["docs", "vm"]) saveDatasetRetention(server.app.database.db, "p1", path, policy, NOW);
}

const post = (url: string, payload: object) => server.request({ method: "POST", url, payload });
const rows = async () => helper.fakes.fileSystem.listDatasets("tank");
const sizeOf = async (name: string) => (await rows()).find((row) => row.name === name)?.sizeBytes;
const names = async (): Promise<string[]> => (await rows()).map((dataset) => dataset.name);
const paths = (): string[] => listDatasetRetention(server.app.database.db, "p1").map((row) => row.datasetPath);
const audit = () => server.app.database.db.select().from(auditEntries).all();

async function confirm(payload: object): Promise<{ confirmationId: string; phrase: string; preview: object }> {
  const issued = await post("/api/confirmations", payload);
  expect(issued.statusCode).toBe(200);
  return issued.json();
}

describe("the zvol routes on a real helper", () => {
  it("create a zvol, refusing a name taken, a size that isn't one and a sleeping Pool", async () => {
    await server.signIn();
    await pools();

    expect((await post("/api/pools/p1/zvols", { name: "tank/docs/disk", sizeBytes: 4 * MiB, sparse: true })).statusCode).toBe(204);
    expect((await rows()).find((row) => row.name === "tank/docs/disk")).toMatchObject({ type: "zvol", sizeBytes: 4 * MiB, sparse: true });
    const taken = await post("/api/pools/p1/zvols", { name: "tank/vm", sizeBytes: MiB, sparse: false });
    expect([taken.statusCode, taken.json()]).toEqual([409, { code: "name-taken", message: "tank/vm already exists." }]);
    expect((await post("/api/pools/p1/zvols", { name: "tank/x", sizeBytes: 1000, sparse: false })).json()).toMatchObject({
      code: "invalid-size",
    });
    expect((await post("/api/pools/p1/zvols", { name: "tank/nope/x", sizeBytes: MiB, sparse: false })).statusCode).toBe(404);
    expect((await post("/api/pools/p2/zvols", { name: "sleepy/docs/x", sizeBytes: MiB, sparse: false })).json()).toMatchObject({
      code: "asleep",
    });
    const huge = await post("/api/pools/p1/zvols", { name: "tank/huge", sizeBytes: 2 ** 50, sparse: false });
    expect([huge.statusCode, huge.json()]).toEqual([502, { code: "zfs-failed", message: expect.stringContaining("out of space") }]);
    expect(audit()).toEqual([]);
  });

  it("grow a zvol with no confirmation and no audit entry, and refuse the size it has", async () => {
    await server.signIn();
    await pools();

    expect((await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB })).statusCode).toBe(204);
    expect(await sizeOf("tank/vm")).toBe(16 * MiB);
    const same = await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 16 * MiB });
    expect([same.statusCode, same.json()]).toEqual([409, expect.objectContaining({ code: "same-size" })]);
    const filesystem = await post("/api/pools/p1/zvols/resize", { zvol: "tank/docs", sizeBytes: 16 * MiB });
    expect([filesystem.statusCode, filesystem.json()]).toEqual([409, expect.objectContaining({ code: "not-a-zvol" })]);
    expect(audit()).toEqual([]);
  });

  it("shrink a zvol after a typed confirmation, writing the zvol-shrink entry", async () => {
    await server.signIn();
    await pools();

    const required = await post("/api/pools/p1/zvols/resize", { zvol: "tank/vm", sizeBytes: 4 * MiB });
    expect([required.statusCode, required.json()]).toEqual([409, expect.objectContaining({ code: "confirmation-required" })]);
    const { confirmationId, phrase, preview } = await confirm({ operation: "zvol.resize", target: "tank/vm", sizeBytes: 4 * MiB });
    expect([phrase, preview]).toEqual([
      "tank/vm",
      { operation: "zvol.resize", zvol: "tank/vm", sizeBytesNow: 8 * MiB, sizeBytesAfter: 4 * MiB, bytesLost: 4 * MiB },
    ]);
    const mismatch = await post("/api/pools/p1/zvols/resize", {
      zvol: "tank/vm",
      sizeBytes: 4 * MiB,
      confirmation: { id: confirmationId, typed: "tank/v" },
    });
    expect([mismatch.statusCode, mismatch.json()]).toEqual([409, expect.objectContaining({ code: "confirmation-mismatch" })]);
    expect(audit()).toEqual([]);

    const again = await confirm({ operation: "zvol.resize", target: "tank/vm", sizeBytes: 4 * MiB });
    const shrunk = await post("/api/pools/p1/zvols/resize", {
      zvol: "tank/vm",
      sizeBytes: 4 * MiB,
      confirmation: { id: again.confirmationId, typed: "tank/vm" },
    });
    expect(shrunk.statusCode).toBe(204);
    expect(await sizeOf("tank/vm")).toBe(4 * MiB);
    expect(audit()).toEqual([
      expect.objectContaining({
        action: "zvol-shrink",
        poolId: "p1",
        poolName: "tank",
        diskId: "d1",
        diskName: "Photos",
        result: "succeeded",
        detail: `Shrank zvol tank/vm on pool tank (Photos) from 8.4 MB to 4.2 MB. Confirmation ${again.confirmationId}.`,
      }),
    ]);
  });

  it("refuse a shrink or destroy while the Pool is browsed, and end browsing when asked", async () => {
    await server.signIn();
    await pools();
    const ended: string[] = [];
    server.app.services.disks.leases.acquireBrowse("p1", { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });
    const { confirmationId } = await confirm({ operation: "zvol.destroy", target: "tank/vm" });
    const confirmation = { id: confirmationId, typed: "tank/vm" };

    const refused = await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation });
    expect([refused.statusCode, refused.json()]).toEqual([409, expect.objectContaining({ code: "browse-open" })]);
    expect(ended).toEqual([]);
    const done = await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation, endBrowsing: true });
    expect(done.statusCode).toBe(204);
    expect(ended).toEqual(["sleep"]);
  });

  it("destroy a zvol after a typed confirmation, deleting its retention and writing the zvol-destroy entry", async () => {
    await server.signIn();
    await pools();
    helper.fakes.zfsHost.addSnapshot({ dataset: "tank/vm", name: "s1", usedBytes: 0 });

    const { confirmationId, preview } = await confirm({ operation: "zvol.destroy", target: "tank/vm" });
    expect(preview).toEqual({ operation: "zvol.destroy", zvol: "tank/vm", snapshots: ["tank/vm@s1"], reclaimBytes: 3000 });
    const destroyed = await post("/api/pools/p1/zvols/destroy", {
      zvol: "tank/vm",
      confirmation: { id: confirmationId, typed: "tank/vm" },
    });
    expect(destroyed.statusCode).toBe(204);
    expect(await names()).toEqual(["tank", "tank/docs"]);
    expect(paths()).toEqual(["docs"]);
    expect(audit()).toEqual([
      expect.objectContaining({
        action: "zvol-destroy",
        poolId: "p1",
        diskId: "d1",
        result: "succeeded",
        detail: `Destroyed zvol tank/vm on pool tank (Photos): 1 snapshot, 3 KB freed. Confirmation ${confirmationId}.`,
      }),
    ]);
  });

  it("answer 502 with the host's message and audit a destroy whose command failed", async () => {
    await server.signIn();
    await pools();
    helper.fakes.zfsHost.addSnapshot({ dataset: "tank/vm", name: "s1", usedBytes: 0, holds: ["notlost"] });
    const { confirmationId } = await confirm({ operation: "zvol.destroy", target: "tank/vm" });

    const failed = await post("/api/pools/p1/zvols/destroy", { zvol: "tank/vm", confirmation: { id: confirmationId, typed: "tank/vm" } });

    expect([failed.statusCode, failed.json()]).toEqual([
      502,
      { code: "zfs-failed", message: "cannot destroy snapshot tank/vm@s1: dataset is busy" },
    ]);
    expect(paths()).toEqual(["docs", "vm"]);
    expect(audit()).toEqual([
      expect.objectContaining({ action: "zvol-destroy", result: "failed", detail: expect.stringContaining(confirmationId) }),
    ]);
  });

  it("refuse a filesystem as a zvol, and a zvol as a dataset to destroy", async () => {
    await server.signIn();
    await pools();

    const asZvol = await post("/api/confirmations", { operation: "zvol.destroy", target: "tank/docs" });
    expect([asZvol.statusCode, asZvol.json()]).toEqual([409, expect.objectContaining({ code: "not-a-zvol" })]);
    const sleeping = await post("/api/confirmations", { operation: "zvol.destroy", target: "sleepy/vm" });
    expect([sleeping.statusCode, sleeping.json()]).toEqual([409, expect.objectContaining({ code: "asleep" })]);
    const { confirmationId } = await confirm({ operation: "zvol.destroy", target: "tank/vm" });
    const asDataset = await post("/api/pools/p1/datasets/destroy", {
      dataset: "tank/vm",
      confirmation: { id: confirmationId, typed: "tank/vm" },
    });
    expect(asDataset.statusCode).toBe(409);
    expect(await names()).toContain("tank/vm");
    expect(audit()).toEqual([]);
  });
});
