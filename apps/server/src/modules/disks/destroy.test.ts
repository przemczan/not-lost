import {
  getHealth,
  getSyncRun,
  insertSyncJob,
  insertSyncRun,
  listDatasetRetention,
  recordHealth,
  saveDatasetRetention,
} from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness } from "./test-kit.ts";

let h: DiskHarness;

const confirmation = { id: "7d3f0e8e-56a4-4a43-9d6f-0d4a4c1b2a11", typed: "tank" };
const NOW = "2026-12-01T10:00:00.000Z";

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

function addJob(poolId: string): void {
  insertSyncJob(h.database.db, {
    share: { id: "s1", address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id: "j1",
      name: "Photos",
      shareId: "s1",
      sourceSubpath: "",
      poolId,
      destinationPath: "photos",
      excludes: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
}

function addRun(id: string, poolId: string, poolName: string): void {
  insertSyncRun(h.database.db, {
    id,
    jobId: null,
    jobName: "Photos",
    poolId,
    poolName,
    diskLabel: "Photos",
    trigger: "manual",
    status: "succeeded",
    queuedAt: NOW,
    endedAt: NOW,
  });
}

describe("Destroy pool refuses before any host command", () => {
  it("refuses a Pool that isn't imported, with the card saying so", async () => {
    const disk = h.add();
    await h.disks.ready;

    expect(h.disks.getPool(disk.poolId)?.destroy).toMatchObject({ blocked: "asleep" });
    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({ code: "asleep" });
    expect(h.client.callsTo("pool.destroy")).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  it("refuses a Pool with sync jobs, and one with a run", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "r1", keepAwake: false });

    expect(h.disks.getPool(disk.poolId)?.destroy).toMatchObject({ blocked: "run-active", jobCount: 0 });
    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({ code: "run-active" });
    h.disks.leases.release(lease);
    addJob(disk.poolId);

    expect(h.disks.getPool(disk.poolId)?.destroy).toMatchObject({ blocked: "has-jobs", jobCount: 1 });
    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({
      code: "has-jobs",
      message: "Delete or move its 1 sync job first.",
    });
    expect(h.client.callsTo("pool.destroy")).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  it("refuses an unknown Pool, and writes no entry for the helper's refusal", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    h.client.failNext(
      "pool.destroy",
      new HelperError("NotAllowed", "The confirmation does not match.", { reason: "confirmation-mismatch" }),
    );

    await expect(h.disks.destroyPool("nope", confirmation)).rejects.toMatchObject({ code: "unknown-pool" });
    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({ code: "confirmation-mismatch" });
    expect(h.poolRow(disk.poolId)).toBeDefined();
    expect(h.audit).toEqual([]);
  });
});

describe("a destroy of an added Pool", () => {
  it("forgets a Disk left with no Pool, with its Health and retention, and keeps its runs", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await h.disks.ready;
    recordHealth(h.database.db, disk.id, { report: { kind: "ata" }, unavailableReason: null, readAt: NOW });
    saveDatasetRetention(h.database.db, disk.poolId, "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);
    addRun("r1", disk.poolId, disk.poolName);
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "b1", onEnd: () => undefined });
    const removed: string[] = [];
    h.disks.onDiskRemoved((diskId) => removed.push(diskId));

    await expect(h.disks.destroyPool(disk.poolId, confirmation)).resolves.toEqual({ disksForgotten: [{ id: disk.id, label: "Photos" }] });

    expect(h.client.callsTo("pool.destroy")).toHaveLength(1);
    expect(h.poolRow(disk.poolId)).toBeUndefined();
    expect(h.row(disk.id)).toBeUndefined();
    expect(getHealth(h.database.db, disk.id)).toBeNull();
    expect(listDatasetRetention(h.database.db, disk.poolId)).toEqual([]);
    expect(getSyncRun(h.database.db, "r1")).toMatchObject({ poolId: null, poolName: disk.poolName, diskLabel: "Photos" });
    expect(h.disks.list()).toEqual([]);
    expect(removed).toEqual([disk.id]);
    expect(h.audit).toEqual([
      {
        action: "pool-destroy",
        pool: { id: disk.poolId, name: disk.poolName },
        disk: { id: disk.id, name: "Photos" },
        result: "succeeded",
        detail: `Destroyed pool ${disk.poolName} (GUID ${disk.guid}, single, 1.1 GB, 1 MB used) on Photos. Forgot Photos, left with no pool, so Prepare a disk can use it again. Confirmation ${confirmation.id}.`,
      },
    ]);
    // The disk is a USB disk that isn't added, which Prepare a disk can wipe.
    expect(await h.disks.listUsbDisks()).toMatchObject([{ busId: disk.busId, addedAs: null }]);
  });

  it("keeps a Disk that holds another Pool, which sleeps as its setting says", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;

    expect(h.disks.getPool(other)?.destroy.disksForgotten).toEqual([]);
    await expect(h.disks.destroyPool(other, confirmation)).resolves.toEqual({ disksForgotten: [] });

    expect(h.poolRow(other)).toBeUndefined();
    expect(h.row(disk.id)).toBeDefined();
    expect(h.disks.get(disk.id)?.pools.map((pool) => pool.id)).toEqual([disk.poolId]);
    expect(h.audit).toMatchObject([{ action: "pool-destroy", result: "succeeded" }]);
    expect(h.audit[0]?.detail).not.toContain("Forgot");
  });

  it("destroys a degraded Mirror and forgets both its Disks", async () => {
    const mirror = h.addMirror({ imported: true, plugged: [true, false] });
    await h.disks.ready;

    await expect(h.disks.destroyPool(mirror.poolId, confirmation)).resolves.toEqual({
      disksForgotten: mirror.sides.map((side) => ({ id: side.id, label: side.label })),
    });

    expect(h.poolRow(mirror.poolId)).toBeUndefined();
    for (const side of mirror.sides) expect(h.row(side.id)).toBeUndefined();
    expect(h.audit[0]?.detail).toContain(`on ${mirror.sides[0].label} and ${mirror.sides[1].label}`);
  });

  it("keeps every row when the host's command fails, with the Pool's failed problem and a failed entry", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await h.disks.ready;
    h.client.hostFailsNext("pool.destroy", "cannot destroy 'tank': pool is busy");

    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({
      code: "destroy-failed",
      message: "cannot destroy 'tank': pool is busy",
    });

    expect(h.row(disk.id)).toBeDefined();
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "failed", problemMessage: "cannot destroy 'tank': pool is busy" });
    expect(h.audit).toMatchObject([
      {
        action: "pool-destroy",
        result: "failed",
        detail: expect.stringContaining("failed: cannot destroy 'tank': pool is busy"),
      },
    ]);
  });

  it("writes a failed entry when the host's command times out", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    h.client.failNext("pool.destroy", new HelperError("TimedOut", "zpool destroy took too long."));

    await expect(h.disks.destroyPool(disk.poolId, confirmation)).rejects.toMatchObject({ code: "destroy-failed" });
    expect(h.poolRow(disk.poolId)).toBeDefined();
    expect(h.audit).toMatchObject([{ action: "pool-destroy", result: "failed" }]);
  });
});
