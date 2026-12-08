import { insertSyncJob, insertSyncRun, listDatasetRetention, saveDatasetRetention } from "@notlost/core";
import { ZfsOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import type { LeaseId } from "../disks/index.ts";
import { DiskHarness, type KnownDisk } from "../disks/test-kit.ts";
import type { ZvolService } from "./types.ts";
import { createZvolService } from "./zvol-service.ts";

const NOW = "2026-12-08T10:00:00.000Z";
const MiB = 1024 * 1024;
const CONFIRMATION = { id: "8b0f6c1e-2f0a-4c55-9a3e-0d1c2b3a4f5e", typed: "tank/vm" };
const policy = { days: 1, weeks: 0, months: 0, years: 0 };

let h: DiskHarness;
let service: ZvolService | undefined;

/** Created at first use, so the disks a test adds first are there for the disk service's first pass. */
function zvols(): ZvolService {
  service ??= createZvolService({
    database: h.database,
    helper: h.client,
    disks: h.disks,
    audit: { record: (entry) => void h.audit.push(entry) },
  });
  return service;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h = new DiskHarness();
  service = undefined;
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

/** An imported Pool `tank` with `docs` and the 8 MiB zvol `vm` using 2 GB, on a Disk labelled Photos. */
async function tank(): Promise<KnownDisk> {
  const disk = h.add({
    poolName: "tank",
    label: "Photos",
    imported: true,
    datasets: [{ name: "docs" }, { name: "vm", type: "zvol", sizeBytes: 8 * MiB, usedBytes: 2_000_000_000 }],
  });
  await h.disks.ready;
  return disk;
}

const rows = async () => h.zfsHost.fileSystem.listDatasets("tank");
const names = async (): Promise<string[]> => (await rows()).map((dataset) => dataset.name);
const sizeOf = async (name: string): Promise<number | null | undefined> => (await rows()).find((row) => row.name === name)?.sizeBytes;
const paths = (disk: KnownDisk): string[] => listDatasetRetention(h.database.db, disk.poolId).map((row) => row.datasetPath);

/** A job of the Pool with a run of it in `status`, holding the Pool's run lease. */
function seedRun(disk: KnownDisk, status: "queued" | "running"): LeaseId {
  insertSyncJob(h.database.db, {
    share: { id: "share-1", address: "//nas/a", username: "me", encryptedPassword: "x", createdAt: NOW, updatedAt: NOW },
    job: {
      id: "j1",
      name: "Job j1",
      shareId: "share-1",
      sourceSubpath: "",
      poolId: disk.poolId,
      destinationPath: "docs",
      mirror: false,
      excludes: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  insertSyncRun(h.database.db, {
    id: "run-j1",
    jobId: "j1",
    jobName: "Job j1",
    poolId: disk.poolId,
    poolName: "tank",
    diskLabel: "Photos",
    trigger: "manual",
    status,
    queuedAt: NOW,
    ...(status === "running" ? { startedAt: NOW } : {}),
  });
  return h.disks.leases.acquireRun(disk.poolId, { runId: "run-j1", keepAwake: false });
}

describe("creating a zvol", () => {
  it("creates it on the Pool's queue during a run and a browse, with no audit entry", async () => {
    const disk = await tank();
    seedRun(disk, "running");
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: () => undefined });

    await zvols().create(disk.poolId, { name: "tank/docs/disk", sizeBytes: 4 * MiB, sparse: true });

    expect(h.client.callsTo("zvol.create")).toEqual([`zvol.create {"zvol":"tank/docs/disk","sizeBytes":${4 * MiB},"sparse":true}`]);
    expect((await rows()).find((row) => row.name === "tank/docs/disk")).toMatchObject({ type: "zvol", sizeBytes: 4 * MiB, sparse: true });
    expect(h.audit).toEqual([]);
  });

  it("is refused for a sleeping Pool, a name taken, a size that isn't one, and passes the host's failure on", async () => {
    const disk = await tank();
    const asleep = h.add({ poolName: "sleepy", datasets: [{ name: "docs" }] });
    await h.disks.ready;

    await expect(zvols().create(asleep.poolId, { name: "sleepy/docs/vm", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "asleep",
    });
    await expect(zvols().create(disk.poolId, { name: "tank/vm", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "name-taken",
    });
    await expect(zvols().create(disk.poolId, { name: "tank", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "name-taken",
    });
    await expect(zvols().create(disk.poolId, { name: "tank/new", sizeBytes: MiB + 1, sparse: false })).rejects.toMatchObject({
      code: "invalid-size",
    });
    await expect(zvols().create(disk.poolId, { name: "tank/new", sizeBytes: 0, sparse: false })).rejects.toMatchObject({
      code: "invalid-size",
    });
    await expect(zvols().create(disk.poolId, { name: "other/new", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(zvols().create("nope", { name: "tank/new", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({ code: "not-found" });
    // Only the name taken reached the helper: the rest were refused before it.
    expect(h.client.callsTo("zvol.create")).toHaveLength(1);

    await expect(zvols().create(disk.poolId, { name: "tank/huge", sizeBytes: 2 ** 50, sparse: false })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot create 'tank/huge': out of space",
    });
    h.client.failNext("zvol.create", new HelperError("NotAllowed", "Bad size.", { reason: "invalid-size" }));
    await expect(zvols().create(disk.poolId, { name: "tank/new", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "invalid-size",
    });
    h.client.failNext("zvol.create", new HelperError("NotFound", "Dataset tank/nope does not exist."));
    await expect(zvols().create(disk.poolId, { name: "tank/nope/vm", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "not-found",
    });
    h.client.failNext("zvol.create", new HelperError("InvalidArguments", "tank is a pool's name."));
    await expect(zvols().create(disk.poolId, { name: "tank/x", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "name-taken",
    });
    expect(h.audit).toEqual([]);
  });
});

describe("growing a zvol", () => {
  it("grows it during a run and a browse, with no confirmation and no audit entry", async () => {
    const disk = await tank();
    seedRun(disk, "running");
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 16 * MiB });

    expect(await sizeOf("tank/vm")).toBe(16 * MiB);
    expect(h.client.callsTo("zvol.resize")).toEqual([`zvol.resize {"zvol":"tank/vm","sizeBytes":${16 * MiB}}`]);
    expect(ended).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  it("answers a host failure as zfs-failed, still with no audit entry", async () => {
    const disk = await tank();
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 2 ** 50 })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot set property for 'tank/vm': out of space",
    });
    expect(h.audit).toEqual([]);
  });

  it("maps the helper's refusals", async () => {
    const disk = await tank();
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 8 * MiB })).rejects.toMatchObject({ code: "same-size" });
    await expect(zvols().resize(disk.poolId, { zvol: "tank/docs", sizeBytes: 8 * MiB })).rejects.toMatchObject({ code: "not-a-zvol" });
    await expect(zvols().resize(disk.poolId, { zvol: "tank/nope", sizeBytes: 8 * MiB })).rejects.toMatchObject({ code: "not-found" });
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 3 })).rejects.toMatchObject({ code: "invalid-size" });
    h.client.failNext("zvol.resize", new HelperError("Busy", "Pool tank is in use."));
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 16 * MiB })).rejects.toMatchObject({ code: "busy" });
    expect(h.audit).toEqual([]);
  });
});

describe("shrinking a zvol", () => {
  it("is refused while a run copies into the Pool, never for a queued one", async () => {
    const disk = await tank();
    seedRun(disk, "running");

    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "run-active",
    });
    expect(h.client.callsTo("zvol.resize")).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  it("is refused while the Pool is browsed, unless asked to end browsing", async () => {
    const disk = await tank();
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "browse-open",
    });
    expect(ended).toEqual([]);
    expect(h.client.callsTo("zvol.resize")).toEqual([]);

    await zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION, endBrowsing: true });
    expect(ended).toEqual(["sleep"]);
    expect(await sizeOf("tank/vm")).toBe(4 * MiB);
    expect(h.disks.state(disk.id).power).toBe("awake");
  });

  it("shrinks it with the confirmation and writes the zvol-shrink entry", async () => {
    const disk = await tank();
    seedRun(disk, "queued");

    await zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION });

    expect(await sizeOf("tank/vm")).toBe(4 * MiB);
    expect(h.client.callsTo("zvol.resize")).toEqual([
      `zvol.resize ${JSON.stringify({ zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })}`,
    ]);
    expect(h.audit).toEqual([
      {
        action: "zvol-shrink",
        disk: { id: disk.id, name: "Photos" },
        pool: { id: disk.poolId, name: "tank" },
        result: "succeeded",
        detail: `Shrank zvol tank/vm on pool tank (Photos) from 8.4 MB to 4.2 MB. Confirmation ${CONFIRMATION.id}.`,
      },
    ]);
  });

  it("writes a failed entry, with the size asked for, when the command failed", async () => {
    const disk = await tank();
    h.zfsHost.fileSystem.failures.failNext(
      "resizeZvol",
      new ZfsOperationFailed("unknown", "cannot set property for 'tank/vm': volume is busy"),
    );
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot set property for 'tank/vm': volume is busy",
    });

    expect(await sizeOf("tank/vm")).toBe(8 * MiB);
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "zvol-shrink",
        result: "failed",
        detail:
          "Shrinking zvol tank/vm on pool tank (Photos) from 8.4 MB to 4.2 MB failed: cannot set property for 'tank/vm': volume is busy " +
          `Confirmation ${CONFIRMATION.id}.`,
      }),
    ]);
  });

  it("writes a failed entry when the command timed out, and none for a refusal before it", async () => {
    const disk = await tank();
    for (const reason of ["confirmation-mismatch", "confirmation-required", "target-in-use"] as const) {
      h.client.failNext("zvol.resize", new HelperError("NotAllowed", "Refused.", { reason }));
      await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
        code: reason,
      });
    }
    expect(h.audit).toEqual([]);

    h.client.failNext("zvol.resize", new HelperError("TimedOut", "zfs set took too long."));
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
    });
    expect(h.audit.map((entry) => [entry.action, entry.result, entry.detail])).toEqual([
      [
        "zvol-shrink",
        "failed",
        `Shrinking zvol tank/vm on pool tank (Photos) to 4.2 MB failed: zfs set took too long. Confirmation ${CONFIRMATION.id}.`,
      ],
    ]);
  });

  it("leaves a target it can't size to the helper, with the run check when a confirmation came", async () => {
    const disk = await tank();
    seedRun(disk, "running");

    await expect(zvols().resize(disk.poolId, { zvol: "tank/nope", sizeBytes: 4 * MiB, confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "run-active",
    });
    await expect(zvols().resize(disk.poolId, { zvol: "tank/nope", sizeBytes: 4 * MiB })).rejects.toMatchObject({ code: "not-found" });
    expect(h.client.callsTo("zvol.resize")).toHaveLength(1);
  });
});

describe("destroying a zvol", () => {
  it("destroys it with its snapshots, deletes its retention, and writes the zvol-destroy entry", async () => {
    const disk = await tank();
    for (const path of ["docs", "vm"]) saveDatasetRetention(h.database.db, disk.poolId, path, policy, NOW);
    h.zfsHost.addSnapshot({ dataset: "tank/vm", name: "s1", usedBytes: 0 });
    h.zfsHost.addSnapshot({ dataset: "tank/vm", name: "s2", usedBytes: 0 });

    await zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION });

    expect(await names()).toEqual(["tank", "tank/docs"]);
    expect(paths(disk)).toEqual(["docs"]);
    expect(h.client.callsTo("zvol.destroy")).toEqual([`zvol.destroy ${JSON.stringify({ zvol: "tank/vm", confirmation: CONFIRMATION })}`]);
    expect(h.audit).toEqual([
      {
        action: "zvol-destroy",
        disk: { id: disk.id, name: "Photos" },
        pool: { id: disk.poolId, name: "tank" },
        result: "succeeded",
        detail: `Destroyed zvol tank/vm on pool tank (Photos): 2 snapshots, 2 GB freed. Confirmation ${CONFIRMATION.id}.`,
      },
    ]);
  });

  it("writes a failed entry, keeps the retention and answers zfs-failed when the command failed", async () => {
    const disk = await tank();
    saveDatasetRetention(h.database.db, disk.poolId, "vm", policy, NOW);
    h.zfsHost.addSnapshot({ dataset: "tank/vm", name: "s1", usedBytes: 0, holds: ["notlost"] });

    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot destroy snapshot tank/vm@s1: dataset is busy",
    });

    expect(paths(disk)).toEqual(["vm"]);
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "zvol-destroy",
        pool: { id: disk.poolId, name: "tank" },
        result: "failed",
        detail:
          "Destroying zvol tank/vm on pool tank (Photos) failed: cannot destroy snapshot tank/vm@s1: dataset is busy " +
          `It was to take 1 snapshot. Confirmation ${CONFIRMATION.id}.`,
      }),
    ]);
  });

  it("writes no entry for a refusal before any command", async () => {
    const disk = await tank();
    saveDatasetRetention(h.database.db, disk.poolId, "vm", policy, NOW);
    for (const reason of ["confirmation-mismatch", "confirmation-expired", "target-in-use", "target-system"] as const) {
      h.client.failNext("zvol.destroy", new HelperError("NotAllowed", "Refused.", { reason }));
      await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({ code: reason });
    }
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "not-a-zvol",
    });
    h.client.failNext("zvol.destroy", new HelperError("InvalidArguments", "tank/docs is not a zvol."));
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "not-a-zvol",
    });
    h.client.failNext("zvol.destroy", new HelperError("Busy", "Pool tank is in use."));
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({ code: "busy" });
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/nope", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "not-found",
    });

    expect(h.audit).toEqual([]);
    expect(await names()).toContain("tank/vm");
    expect(paths(disk)).toEqual(["vm"]);
  });

  it("is refused while a run copies into the Pool or the Pool is browsed, unless asked to end browsing", async () => {
    const disk = await tank();
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "browse-open",
    });
    const run = seedRun(disk, "running");
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION, endBrowsing: true })).rejects.toMatchObject({
      code: "run-active",
    });
    expect(h.client.callsTo("zvol.destroy")).toEqual([]);
    expect(ended).toEqual([]);
    h.disks.leases.release(run);

    await zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION, endBrowsing: true });
    expect(ended).toEqual(["sleep"]);
    expect(await names()).not.toContain("tank/vm");
    expect(h.audit.map((entry) => entry.result)).toEqual(["succeeded"]);
  });

  it("is refused while the Pool is asleep", async () => {
    const asleep = h.add({ poolName: "sleepy", datasets: [{ name: "vm", type: "zvol" }] });
    await h.disks.ready;
    await expect(zvols().destroy(asleep.poolId, { zvol: "sleepy/vm", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "asleep",
    });
    expect(h.client.callsTo("zvol.destroy")).toEqual([]);
  });
});

describe("a Pool open read-only", () => {
  it("refuses every zvol change with read-only before any host command", async () => {
    const disk = h.add({ poolName: "tank", imported: true, readOnly: true, datasets: [{ name: "vm", type: "zvol", sizeBytes: 8 * MiB }] });
    await h.disks.ready;
    const readOnly = { code: "read-only", message: "Pool tank is open read-only." };

    await expect(zvols().create(disk.poolId, { name: "tank/disk", sizeBytes: MiB, sparse: false })).rejects.toMatchObject(readOnly);
    await expect(zvols().resize(disk.poolId, { zvol: "tank/vm", sizeBytes: 16 * MiB })).rejects.toMatchObject(readOnly);
    await expect(zvols().destroy(disk.poolId, { zvol: "tank/vm", confirmation: CONFIRMATION })).rejects.toMatchObject(readOnly);
    expect(h.client.calls.filter((call) => call.startsWith("zvol."))).toEqual([]);
  });

  it("answers read-only when the helper finds the pool open read-only", async () => {
    const disk = await tank();
    h.client.failNext("zvol.create", new HelperError("NotAllowed", "Pool tank is read-only.", { reason: "pool-read-only" }));

    await expect(zvols().create(disk.poolId, { name: "tank/disk", sizeBytes: MiB, sparse: false })).rejects.toMatchObject({
      code: "read-only",
    });
  });
});
