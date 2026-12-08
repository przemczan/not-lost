import {
  getHealth,
  getSyncRun,
  insertPool,
  insertSyncJob,
  insertSyncRun,
  listDatasetRetention,
  recordHealth,
  saveDatasetRetention,
} from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness, type KnownDisk, type MirrorPool } from "./test-kit.ts";
import { runningScan } from "./testing.ts";

let h: DiskHarness;

const NOW = "2026-12-01T10:00:00.000Z";

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

/** The helper's commands that change the host. A remove may only export, unbind and spin down. */
const MUTATING = [
  "pool.export",
  "usb.unbind",
  "usb.spinDown",
  "usb.bind",
  "pool.import",
  "pool.destroy",
  "disk.wipe",
  "disk.writePartitionTable",
];
const mutatingCalls = (): string[] => MUTATING.flatMap((operation) => h.client.callsTo(operation));
const destructiveCalls = (): string[] =>
  ["pool.destroy", "disk.wipe", "disk.writePartitionTable"].flatMap((operation) => h.client.callsTo(operation));

function addJob(poolId: string, id = "j1"): void {
  insertSyncJob(h.database.db, {
    share: { id: `s-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name: `Photos ${id}`,
      shareId: `s-${id}`,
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

const missingSinceOf = (mirror: MirrorPool): (string | null)[] =>
  mirror.sides.map((side) => h.members(mirror.poolId).find((member) => member.vdevGuid === side.member.vdevGuid)?.missingSince ?? null);

async function ready(): Promise<void> {
  await h.disks.ready;
  await tick(0);
}

/** A refusal: the detail's card shows it, the remove answers it, and nothing changes on the host or in the database. */
async function expectRefused(disk: Pick<KnownDisk, "id">, code: string, message?: string): Promise<void> {
  expect(h.disks.get(disk.id)?.remove.blocked).toBe(code);
  const exports = h.client.callsTo("pool.export").length;
  await expect(h.disks.removeDisk(disk.id)).rejects.toMatchObject({ code, ...(message === undefined ? {} : { message }) });
  expect(h.client.callsTo("pool.export")).toHaveLength(exports);
  expect(h.row(disk.id)).toBeDefined();
  expect(h.audit).toEqual([]);
}

describe("Remove disk of a Disk with a Single Pool", () => {
  it("exports and unbinds an awake disk, forgets the Disk, its Pool, Health and retention, and keeps its runs", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await ready();
    recordHealth(h.database.db, disk.id, { report: { kind: "ata" }, unavailableReason: null, readAt: NOW });
    saveDatasetRetention(h.database.db, disk.poolId, "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);
    addRun("r1", disk.poolId, disk.poolName);
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "b1", onEnd: () => ended.push("b1") });
    const removed: string[] = [];
    h.disks.onDiskRemoved((diskId) => removed.push(diskId));

    expect(h.disks.get(disk.id)?.remove).toEqual({
      blocked: null,
      poolsRemoved: [{ id: disk.poolId, name: disk.poolName, jobCount: 0 }],
      poolsKept: [],
      jobCount: 0,
    });
    await expect(h.disks.removeDisk(disk.id)).resolves.toEqual({
      poolsRemoved: [{ id: disk.poolId, name: disk.poolName }],
      poolsKept: [],
    });

    expect(h.client.callsTo("pool.export")).toHaveLength(1);
    expect(h.client.callsTo("usb.unbind")).toHaveLength(1);
    expect(destructiveCalls()).toEqual([]);
    expect(ended).toEqual(["b1"]);
    expect(h.row(disk.id)).toBeUndefined();
    expect(h.poolRow(disk.poolId)).toBeUndefined();
    expect(getHealth(h.database.db, disk.id)).toBeNull();
    expect(listDatasetRetention(h.database.db, disk.poolId)).toEqual([]);
    expect(getSyncRun(h.database.db, "r1")).toMatchObject({ poolId: null, poolName: disk.poolName, diskLabel: "Photos" });
    expect(h.disks.list()).toEqual([]);
    expect(removed).toEqual([disk.id]);
    expect(h.audit).toEqual([
      {
        action: "disk-remove",
        disk: { id: disk.id, name: "Photos" },
        result: "succeeded",
        detail: `Removed disk Photos (0781:5583:SERIAL1); its data stays on the disk. Pools removed: ${disk.poolName}.`,
      },
    ]);
    // The pool stays on the disk, exported, and the disk is a USB disk that isn't added: Prepare a disk offers it.
    expect(await h.zfsHost.fileSystem.listImportedPools()).toEqual([]);
    expect(await h.disks.listUsbDisks()).toMatchObject([{ busId: disk.busId, addedAs: null }]);
  });

  it("removes a Disk that is asleep with no host command", async () => {
    const disk = h.add();
    await ready();

    await expect(h.disks.removeDisk(disk.id)).resolves.toMatchObject({ poolsRemoved: [{ id: disk.poolId }] });

    expect(mutatingCalls()).toEqual([]);
    expect(h.row(disk.id)).toBeUndefined();
    expect(h.audit).toMatchObject([{ action: "disk-remove", result: "succeeded" }]);
  });

  it("removes a Disk that isn't plugged in with no host command", async () => {
    const disk = h.add({ plugged: false });
    await ready();

    await expect(h.disks.removeDisk(disk.id)).resolves.toMatchObject({ poolsRemoved: [{ id: disk.poolId }] });

    expect(mutatingCalls()).toEqual([]);
    expect(h.row(disk.id)).toBeUndefined();
    expect(h.poolRow(disk.poolId)).toBeUndefined();
  });

  it("removes every Pool on the Disk", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await ready();

    await h.disks.removeDisk(disk.id);

    expect(h.client.callsTo("pool.export")).toHaveLength(2);
    expect(h.poolRow(disk.poolId)).toBeUndefined();
    expect(h.poolRow(other)).toBeUndefined();
  });

  it("changes no row when an export fails, answering export-failed with a failed entry", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await ready();
    saveDatasetRetention(h.database.db, disk.poolId, "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);
    h.client.failNext("pool.export", new HelperError("CommandFailed", "cannot export 'tank': pool is busy"));

    await expect(h.disks.removeDisk(disk.id)).rejects.toMatchObject({
      code: "export-failed",
      message: "cannot export 'tank': pool is busy",
    });

    expect(h.row(disk.id)).toBeDefined();
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: null });
    expect(listDatasetRetention(h.database.db, disk.poolId)).toHaveLength(1);
    expect(h.audit).toMatchObject([
      { action: "disk-remove", result: "failed", detail: expect.stringContaining("failed: cannot export 'tank': pool is busy") },
    ]);
  });

  it("answers not-found for an unknown Disk, and helper-unavailable without the helper", async () => {
    const disk = h.add();
    await ready();

    await expect(h.disks.removeDisk("nope")).rejects.toMatchObject({ code: "not-found" });
    h.client.setUnavailable(true);
    await tick(60_000);
    await expect(h.disks.removeDisk(disk.id)).rejects.toMatchObject({ code: "helper-unavailable" });
    expect(h.row(disk.id)).toBeDefined();
    expect(h.audit).toEqual([]);
  });
});

describe("Remove disk refuses before any host command", () => {
  it("refuses while a Pool that goes has sync jobs, naming each Pool", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { name: "music" });
    await ready();
    addJob(disk.poolId, "j1");
    addJob(other, "j2");
    addJob(other, "j3");

    expect(h.disks.get(disk.id)?.remove).toMatchObject({
      blocked: "has-jobs",
      jobCount: 3,
      poolsRemoved: expect.arrayContaining([
        { id: disk.poolId, name: disk.poolName, jobCount: 1 },
        { id: other, name: "music", jobCount: 2 },
      ]),
    });
    await expectRefused(disk, "has-jobs");
    await expect(h.disks.removeDisk(disk.id)).rejects.toMatchObject({
      message: expect.stringMatching(/^Delete or move the 3 sync jobs of /),
    });
  });

  it("refuses while a run is queued or running", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.disks.leases.acquireRun(disk.poolId, { runId: "r1", keepAwake: false });

    await expectRefused(disk, "run-active");
  });

  it("refuses during a scrub and a resilver", async () => {
    const scrubbing = h.add({ imported: true });
    const resilvering = h.add({ imported: true });
    h.client.setScan(scrubbing.poolName, runningScan("scrub"));
    h.client.setScan(resilvering.poolName, runningScan("resilver"));
    await ready();

    await expectRefused(scrubbing, "scrub-running");
    await expectRefused(resilvering, "resilvering");
  });

  it("refuses while a Pool on it is open read-only", async () => {
    const disk = h.add({ imported: true, readOnly: true });
    await ready();

    await expectRefused(disk, "read-only");
  });

  it("refuses when the Disk holds a kept Mirror's only up-to-date side", async () => {
    const mirror = h.addMirror({ imported: true, plugged: [false, true], missingSince: [NOW, null] });
    await ready();

    await expectRefused(mirror.sides[1], "last-good-side");
  });

  it("refuses a kept Mirror whose side on this Disk has no vdev GUID yet", async () => {
    const left = h.add();
    const right = h.add();
    insertPool(
      h.database.db,
      { id: "pool-m", name: "m", guid: "77", layout: "mirror" },
      [
        { diskId: left.id, vdevGuid: "771", partitionUuid: null, partitionNumber: null, wholeDisk: true },
        { diskId: right.id, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null },
      ],
      NOW,
    );
    await ready();

    await expectRefused(right, "side-unknown", "Wake m once first, so NotLost knows its side on this disk.");
  });

  it("refuses while a mirror disk is being added to a Pool on it", async () => {
    const disk = h.add({
      imported: true,
      storedVdevGuid: "7001",
      hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true }],
    });
    await ready();
    await h.disks.mirrorDisks.start(disk.poolId, { mode: "add" });

    await expectRefused(disk, "busy");
  });
});

describe("Remove disk of a Disk with a Mirror side", () => {
  it("removes a Mirror whose other side is on no added Disk", async () => {
    const mirror = h.addMirror({ secondAdded: false, plugged: [true, false] });
    await ready();

    await expect(h.disks.removeDisk(mirror.sides[0].id)).resolves.toEqual({
      poolsRemoved: [{ id: mirror.poolId, name: mirror.poolName }],
      poolsKept: [],
    });
    expect(h.poolRow(mirror.poolId)).toBeUndefined();
  });

  it("keeps a Mirror whose other side is on an added Disk, degraded, and links the side again when the disk is added back", async () => {
    const mirror = h.addMirror({ imported: true });
    const [kept, removedSide] = mirror.sides;
    await ready();
    addJob(mirror.poolId);
    saveDatasetRetention(h.database.db, mirror.poolId, "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);

    expect(h.disks.get(removedSide.id)?.remove).toEqual({
      blocked: null,
      poolsRemoved: [],
      poolsKept: [{ id: mirror.poolId, name: mirror.poolName, sideUnknown: false }],
      jobCount: 0,
    });
    await expect(h.disks.removeDisk(removedSide.id)).resolves.toEqual({
      poolsRemoved: [],
      poolsKept: [{ id: mirror.poolId, name: mirror.poolName }],
    });

    expect(h.client.callsTo("pool.export")).toHaveLength(1);
    expect(destructiveCalls()).toEqual([]);
    expect(h.row(removedSide.id)).toBeUndefined();
    expect(h.poolRow(mirror.poolId)).toBeDefined();
    expect(listDatasetRetention(h.database.db, mirror.poolId)).toHaveLength(1);
    expect(h.members(mirror.poolId).map((member) => [member.diskId, member.vdevGuid])).toEqual(
      expect.arrayContaining([
        [kept.id, kept.member.vdevGuid],
        [null, removedSide.member.vdevGuid],
      ]),
    );
    expect(missingSinceOf(mirror)).toEqual([null, expect.any(String)]);
    // As after Sleep: the other Disk had the exported Mirror only, so it sleeps too.
    await tick(0);
    expect(h.disks.get(kept.id)?.state.power).toBe("asleep");
    expect(h.audit).toMatchObject([
      { action: "disk-remove", result: "succeeded", detail: expect.stringContaining(`Mirrors kept degraded: ${mirror.poolName}.`) },
    ]);

    // The Pool wakes degraded from the other Disk.
    h.usb.removeDevice(removedSide.busId);
    h.zfsHost.setPoolMembers(mirror.poolName, [kept.member], [removedSide.member.vdevGuid]);
    await h.disks.ensurePoolAwake(mirror.poolId);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBe("pool-degraded");
    await h.disks.sleepPool(mirror.poolId);

    // Add disk finds the exported pool and links the waiting side again by its vdev GUID.
    h.usb.addDevice({
      busId: removedSide.busId,
      vendor: "0781",
      product: "5583",
      serial: "M-back",
      blockDevices: [removedSide.member.disk],
    });
    h.zfsHost.setPoolMembers(mirror.poolName, [kept.member, removedSide.member]);
    await tick(60_000);
    const additionId = await h.disks.startAddition({ busId: removedSide.busId, label: "Back" });
    await tick(0);
    expect(h.disks.getAddition(additionId)?.pools).toMatchObject([{ name: mirror.poolName, layout: "mirror", mirroredWith: kept.label }]);
    await h.disks.confirmAddition(additionId);

    const diskId = h.disks.getAddition(additionId)?.diskId ?? "";
    expect(h.members(mirror.poolId).map((member) => [member.diskId, member.vdevGuid])).toEqual(
      expect.arrayContaining([
        [kept.id, kept.member.vdevGuid],
        [diskId, removedSide.member.vdevGuid],
      ]),
    );
  });
});
