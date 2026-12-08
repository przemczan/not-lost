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

/** The Pool `p1` (`tank`) on Disk `d1`, imported, with `docs`, `docs/a` and `docs-old`; and `p2` (`sleepy`) asleep. */
async function pools(): Promise<void> {
  const { usb, zfsHost } = helper.fakes;
  usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sdb"] });
  const guid = zfsHost.addPool({
    name: "tank",
    imported: true,
    devices: ["sdb"],
    datasets: [{ name: "docs", usedBytes: 2000 }, { name: "docs/a" }, { name: "docs-old" }],
  });
  seedDisk(server.app.database.db, { id: "d1", label: "Photos", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583", serial: "S2", bound: false, blockDevices: ["sdc"] });
  const sleepy = zfsHost.addPool({ name: "sleepy", imported: false, devices: ["sdc"], datasets: [{ name: "docs" }] });
  seedDisk(server.app.database.db, { id: "d2", serial: "S2", busId: "2-2", poolName: "sleepy", guid: sleepy, poolId: "p2" });
  await vi.waitFor(() => {
    expect(server.app.services.disks.state("d1").power).toBe("awake");
    expect(server.app.services.disks.state("d2").power).toBe("asleep");
  });
  for (const path of ["docs", "docs/a", "docs-old"]) saveDatasetRetention(server.app.database.db, "p1", path, policy, NOW);
}

const post = (url: string, payload: object) => server.request({ method: "POST", url, payload });
const names = async (): Promise<string[]> => (await helper.fakes.fileSystem.listDatasets("tank")).map((dataset) => dataset.name);
const paths = (): string[] => listDatasetRetention(server.app.database.db, "p1").map((row) => row.datasetPath);
const audit = () => server.app.database.db.select().from(auditEntries).all();
const get = (dataset: string, poolId = "p1") =>
  server.request({ method: "GET", url: `/api/pools/${poolId}/datasets/properties?dataset=${encodeURIComponent(dataset)}` });
const set = (payload: object) => post("/api/pools/p1/datasets/properties", payload);

describe("the dataset routes on a real helper", () => {
  it("need a session", async () => {
    expect((await post("/api/pools/p1/datasets", { name: "tank/new" })).statusCode).toBe(401);
    expect((await post("/api/confirmations", { operation: "dataset.destroy", target: "tank/docs" })).statusCode).toBe(401);
  });

  it("create and rename a dataset, moving its retention", async () => {
    await server.signIn();
    await pools();

    expect((await post("/api/pools/p1/datasets", { name: "tank/docs/new" })).statusCode).toBe(204);
    const taken = await post("/api/pools/p1/datasets", { name: "tank/docs" });
    expect([taken.statusCode, taken.json()]).toEqual([409, { code: "name-taken", message: "tank/docs already exists." }]);
    expect((await post("/api/pools/p1/datasets", { name: "tank/nope/new" })).statusCode).toBe(404);
    expect((await post("/api/pools/p1/datasets", { name: "tank" })).json()).toMatchObject({ code: "invalid-name" });
    expect((await post("/api/pools/p2/datasets", { name: "sleepy/new" })).json()).toMatchObject({ code: "asleep" });
    expect((await post("/api/pools/p9/datasets", { name: "tank/new" })).statusCode).toBe(404);
    expect((await post("/api/pools/p1/datasets", { name: "" })).json()).toMatchObject({ code: "invalid-request" });

    const renamed = await post("/api/pools/p1/datasets/rename", { dataset: "tank/docs", newName: "tank/papers" });
    expect(renamed.statusCode).toBe(204);
    expect(await names()).toEqual(["tank", "tank/docs-old", "tank/papers", "tank/papers/a", "tank/papers/new"]);
    expect(paths()).toEqual(["docs-old", "papers", "papers/a"]);
    const root = await post("/api/pools/p1/datasets/rename", { dataset: "tank", newName: "tank/x" });
    expect([root.statusCode, root.json()]).toEqual([409, expect.objectContaining({ code: "root-dataset" })]);
    const below = await post("/api/pools/p1/datasets/rename", { dataset: "tank/papers", newName: "tank/papers/a/x" });
    expect([below.statusCode, below.json()]).toEqual([409, expect.objectContaining({ code: "invalid-name" })]);
    expect(audit()).toEqual([]);
  });

  it("rename a zvol, moving its retention, with no mount to move", async () => {
    await server.signIn();
    await pools();
    helper.fakes.zfsHost.addDataset("tank", { name: "vm", type: "zvol", sizeBytes: 8 * 1024 * 1024 });
    saveDatasetRetention(server.app.database.db, "p1", "vm", policy, NOW);

    const renamed = await post("/api/pools/p1/datasets/rename", { dataset: "tank/vm", newName: "tank/docs/vm" });
    expect(renamed.statusCode).toBe(204);
    const moved = (await helper.fakes.fileSystem.listDatasets("tank")).find((dataset) => dataset.name === "tank/docs/vm");
    expect(moved).toMatchObject({ type: "zvol", sizeBytes: 8 * 1024 * 1024, mounted: false });
    expect(await names()).not.toContain("tank/vm");
    expect(paths()).toEqual(["docs", "docs-old", "docs/a", "docs/vm"]);
    expect(audit()).toEqual([]);
  });

  it("refuse a rename or destroy while the Pool is browsed, and end browsing when asked", async () => {
    await server.signIn();
    await pools();
    const ended: string[] = [];
    server.app.services.disks.leases.acquireBrowse("p1", { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    const refused = await post("/api/pools/p1/datasets/rename", { dataset: "tank/docs", newName: "tank/papers" });
    expect([refused.statusCode, refused.json()]).toEqual([409, expect.objectContaining({ code: "browse-open" })]);
    const done = await post("/api/pools/p1/datasets/rename", { dataset: "tank/docs", newName: "tank/papers", endBrowsing: true });
    expect(done.statusCode).toBe(204);
    expect(ended).toEqual(["sleep"]);
  });

  it("destroy a dataset after a typed confirmation, deleting its retention and writing the audit entry", async () => {
    await server.signIn();
    await pools();

    const issued = await post("/api/confirmations", { operation: "dataset.destroy", target: "tank/docs" });
    expect(issued.statusCode).toBe(200);
    const confirmation = issued.json<{ confirmationId: string; phrase: string; preview: object }>();
    expect(confirmation).toMatchObject({
      phrase: "tank/docs",
      preview: { operation: "dataset.destroy", dataset: "tank/docs", goes: { datasets: ["tank/docs", "tank/docs/a"] }, reclaimBytes: 2000 },
    });

    const mismatch = await post("/api/pools/p1/datasets/destroy", {
      dataset: "tank/docs",
      confirmation: { id: confirmation.confirmationId, typed: "tank/doc" },
    });
    expect([mismatch.statusCode, mismatch.json()]).toEqual([409, expect.objectContaining({ code: "confirmation-mismatch" })]);
    const missing = await post("/api/pools/p1/datasets/destroy", {
      dataset: "tank/docs",
      confirmation: { id: "8b0f6c1e-2f0a-4c55-9a3e-0d1c2b3a4f5e", typed: "tank/docs" },
    });
    expect(missing.json()).toMatchObject({ code: expect.stringMatching(/^confirmation-/) });
    expect(audit()).toEqual([]);

    const again = (await post("/api/confirmations", { operation: "dataset.destroy", target: "tank/docs" })).json<{
      confirmationId: string;
    }>();
    const destroyed = await post("/api/pools/p1/datasets/destroy", {
      dataset: "tank/docs",
      confirmation: { id: again.confirmationId, typed: "tank/docs" },
    });
    expect(destroyed.statusCode).toBe(204);
    expect(await names()).toEqual(["tank", "tank/docs-old"]);
    expect(paths()).toEqual(["docs-old"]);
    expect(audit()).toEqual([
      expect.objectContaining({
        action: "dataset-destroy",
        poolId: "p1",
        poolName: "tank",
        diskId: "d1",
        diskName: "Photos",
        result: "succeeded",
        detail: `Destroyed tank/docs on pool tank (Photos): 2 datasets, 0 zvols, 0 snapshots, 2 KB freed. Confirmation ${again.confirmationId}.`,
      }),
    ]);
  });

  it("answer 502 with the host's message and audit a destroy whose command failed", async () => {
    await server.signIn();
    await pools();
    helper.fakes.zfsHost.addSnapshot({ dataset: "tank/docs/a", name: "s1", usedBytes: 0, holds: ["notlost"] });
    const { confirmationId } = (await post("/api/confirmations", { operation: "dataset.destroy", target: "tank/docs" })).json<{
      confirmationId: string;
    }>();

    const failed = await post("/api/pools/p1/datasets/destroy", {
      dataset: "tank/docs",
      confirmation: { id: confirmationId, typed: "tank/docs" },
    });

    expect([failed.statusCode, failed.json()]).toEqual([
      502,
      { code: "zfs-failed", message: "cannot destroy snapshot tank/docs/a@s1: dataset is busy" },
    ]);
    expect(paths()).toEqual(["docs", "docs-old", "docs/a"]);
    expect(audit()).toEqual([
      expect.objectContaining({ action: "dataset-destroy", result: "failed", detail: expect.stringContaining(confirmationId) }),
    ]);
  });
});

describe("the dataset property routes on a real helper", () => {
  it("need a session", async () => {
    expect((await get("tank/docs")).statusCode).toBe(401);
    expect((await set({ dataset: "tank/docs", changes: { compression: "lz4" } })).statusCode).toBe(401);
  });

  it("read and change a dataset's properties, answering them read again", async () => {
    await server.signIn();
    await pools();

    const read = await get("tank/docs");
    expect(read.statusCode).toBe(200);
    expect(read.json()).toMatchObject({
      type: "filesystem",
      properties: { compression: { value: "off" }, quotaBytes: { value: null }, readOnly: { value: false } },
      compressionAlgorithms: expect.arrayContaining(["lz4"]),
      jobsCopyingInto: [],
    });

    const changed = await set({ dataset: "tank/docs", changes: { compression: "lz4", quotaBytes: 1_000_000, accessTime: false } });
    expect(changed.statusCode).toBe(200);
    expect(changed.json()).toMatchObject({
      properties: {
        compression: { value: "lz4", source: "local" },
        quotaBytes: { value: 1_000_000, source: "local" },
        accessTime: { value: false, source: "local" },
      },
    });
    const listed = (await server.request({ method: "GET", url: "/api/pools/p1/datasets" })).json<{
      datasets: { name: string; compression: string; quotaBytes: number | null; readOnly: boolean }[];
    }>();
    expect(listed.datasets.find((dataset) => dataset.name === "tank/docs")).toMatchObject({
      compression: "lz4",
      quotaBytes: 1_000_000,
      readOnly: false,
    });
    expect(paths()).toEqual(["docs", "docs-old", "docs/a"]);
    expect(audit()).toEqual([]);
  });

  it("answer the helper's refusals with the property they are about", async () => {
    await server.signIn();
    await pools();
    helper.fakes.zfsHost.addDataset("tank", { name: "vm", type: "zvol" });

    expect((await get("tank/vm")).json()).toMatchObject({ type: "zvol", properties: { compression: { value: "off" } } });
    const zvolQuota = await set({ dataset: "tank/vm", changes: { quotaBytes: 1000 } });
    expect([zvolQuota.statusCode, zvolQuota.json()]).toEqual([
      409,
      { code: "property-not-applicable", message: expect.any(String), property: "quotaBytes" },
    ]);
    const rootNone = await set({ dataset: "tank", changes: { mountpoint: null } });
    expect([rootNone.statusCode, rootNone.json()]).toEqual([
      409,
      { code: "root-mountpoint", message: expect.any(String), property: "mountpoint" },
    ]);
    const outside = await set({ dataset: "tank/docs", changes: { mountpoint: "/etc/docs" } });
    expect([outside.statusCode, outside.json()]).toEqual([
      409,
      { code: "mountpoint-not-allowed", message: expect.any(String), property: "mountpoint" },
    ]);
    const unknown = await get("tank/nope");
    expect([unknown.statusCode, unknown.json()]).toEqual([404, { code: "not-found", message: "Dataset tank/nope does not exist." }]);
    expect((await get("sleepy/docs", "p2")).json()).toMatchObject({ code: "asleep" });
    expect((await set({ dataset: "tank/docs", changes: {} })).json()).toMatchObject({ code: "invalid-request" });
    expect((await server.request({ method: "GET", url: "/api/pools/p1/datasets/properties" })).statusCode).toBe(400);
  });

  it("create a dataset with properties", async () => {
    await server.signIn();
    await pools();

    const created = await post("/api/pools/p1/datasets", { name: "tank/docs/new", properties: { compression: "zstd", quotaBytes: 2000 } });
    expect(created.statusCode).toBe(204);
    expect((await get("tank/docs/new")).json()).toMatchObject({
      properties: { compression: { value: "zstd", source: "local" }, quotaBytes: { value: 2000, source: "local" } },
    });
    const notOffered = await post("/api/pools/p1/datasets", { name: "tank/other", properties: { compression: "brotli" } });
    expect([notOffered.statusCode, notOffered.json()]).toEqual([
      409,
      { code: "property-not-applicable", message: expect.any(String), property: "compression" },
    ]);
  });
});

describe("the confirmation route on a real helper", () => {
  it("refuses the root dataset, an unknown dataset or Pool and a sleeping Pool", async () => {
    await server.signIn();
    await pools();
    const issue = (target: string) => post("/api/confirmations", { operation: "dataset.destroy", target });

    const root = await issue("tank");
    expect([root.statusCode, root.json()]).toEqual([409, expect.objectContaining({ code: "root-dataset" })]);
    expect((await issue("tank/nope")).statusCode).toBe(404);
    const unknown = await issue("other/docs");
    expect([unknown.statusCode, unknown.json()]).toEqual([404, expect.objectContaining({ code: "not-found" })]);
    const asleep = await issue("sleepy/docs");
    expect([asleep.statusCode, asleep.json()]).toEqual([409, expect.objectContaining({ code: "asleep" })]);
    // One of NotLost's Pools is destroyed only while imported (devices 0011).
    const sleepingPool = await post("/api/confirmations", { operation: "pool.destroy", target: "sleepy" });
    expect([sleepingPool.statusCode, sleepingPool.json()]).toEqual([409, expect.objectContaining({ code: "asleep" })]);
  });
});
