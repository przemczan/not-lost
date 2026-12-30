import { beforeEach, describe, expect, it } from "vitest";
import {
  appendRunBatch,
  countUnseenNotices,
  deleteSyncJob,
  findActiveRunForJob,
  findSyncJobIdByName,
  getRunningRun,
  getSyncJob,
  getSyncRun,
  addDisk,
  IN_MEMORY,
  insertSyncJob,
  insertSyncRun,
  lastEndedRunForJob,
  lastEndedRunIn,
  lastScheduledFor,
  listJobDestinations,
  listQueuedRuns,
  listRunLog,
  listRunsInWindow,
  listRunsPage,
  listRunsWithStatus,
  listScheduledJobs,
  listSyncJobs,
  markRunsSeen,
  migrate,
  openDatabase,
  removeLogsOfRunsEndedBefore,
  smbShares,
  trimRunLog,
  updateSyncJob,
  updateSyncRun,
  type Database,
  type NewSyncRun,
  type NewSyncRunLogLine,
  type SyncRunLogKindValue,
} from "./index.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const at = (minute: number): string => `2026-01-01T00:${String(minute).padStart(2, "0")}:00.000Z`;

let database: Database;

/** A Disk with Single Pools on it, each named after its id. */
function addDiskWithPools(id: string, label: string, poolIds: readonly string[]): void {
  addDisk(
    database.db,
    {
      disk: { id, label, usbVendor: "0781", usbProduct: "5583", usbSerial: id, usbPort: "2-1", usbModel: null, sizeBytes: null },
      pools: poolIds.map((poolId) => ({
        pool: { id: poolId, name: `pool-${poolId}`, guid: `guid-${poolId}`, layout: "single" as const },
        members: [{ diskId: id, vdevGuid: `vdev-${poolId}`, partitionUuid: null, partitionNumber: null, wholeDisk: true }],
      })),
    },
    NOW,
  );
}

function addJob(id: string, name: string, poolId = "p1"): void {
  insertSyncJob(database.db, {
    share: { id: `s-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name,
      shareId: `s-${id}`,
      sourceSubpath: "",
      poolId,
      destinationPath: `backups/${id}`,
      excludes: ["*.tmp"],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
}

function addRun(id: string, overrides: Partial<NewSyncRun> = {}): void {
  insertSyncRun(database.db, {
    id,
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    poolName: "pool-p1",
    diskLabel: "Disk one",
    trigger: "manual",
    status: "queued",
    step: "queued",
    queuedAt: NOW,
    ...overrides,
  });
}

function line(seq: number, kind: SyncRunLogKindValue = "copied"): NewSyncRunLogLine {
  return { seq, at: NOW, kind, text: `line ${seq}` };
}

function storedSeqs(runId: string): number[] {
  return listRunLog(database.db, runId, { limit: 1000, errorsOnly: false }).lines.map((row) => row.seq);
}

function seqs(query: Parameters<typeof listRunLog>[2]): { seqs: number[]; hasOlder: boolean } {
  const page = listRunLog(database.db, "r1", query);
  return { seqs: page.lines.map((row) => row.seq), hasOlder: page.hasOlder };
}

beforeEach(() => {
  database = openDatabase(IN_MEMORY);
  migrate(database);
  addDiskWithPools("d1", "Disk one", ["p1"]);
  addDiskWithPools("d2", "Disk two", ["p2"]);
});

describe("sync jobs", () => {
  it("inserts a job with its share, and gets and lists it with its pool name and disk label", () => {
    addJob("j1", "photos");
    addJob("j2", "Archive", "p2");

    expect(getSyncJob(database.db, "j1")).toEqual({
      job: {
        id: "j1",
        name: "photos",
        shareId: "s-j1",
        sourceSubpath: "",
        poolId: "p1",
        destinationPath: "backups/j1",
        mirror: true,
        automaticSnapshots: true,
        excludes: ["*.tmp"],
        enabled: true,
        schedule: null,
        scheduleSetAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
      share: { id: "s-j1", address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
      poolName: "pool-p1",
      diskLabel: "Disk one",
    });
    expect(getSyncJob(database.db, "nope")).toBeUndefined();
    expect(listSyncJobs(database.db).map((row) => row.job.id)).toEqual(["j2", "j1"]);
    expect(listSyncJobs(database.db, { diskId: "d1" }).map((row) => row.job.id)).toEqual(["j1"]);
    expect(listSyncJobs(database.db, { poolId: "p2" }).map((row) => row.job.id)).toEqual(["j2"]);
    expect(listJobDestinations(database.db, "p2")).toEqual([{ id: "j2", name: "Archive", destinationPath: "backups/j2" }]);
  });

  it("finds a job by name without regard to case and refuses a duplicate name", () => {
    addJob("j1", "Photos");

    expect(findSyncJobIdByName(database.db, "PHOTOS")).toBe("j1");
    expect(findSyncJobIdByName(database.db, "Other")).toBeUndefined();
    expect(() => {
      addJob("j2", "photos");
    }).toThrow(/unique/i);
    // The share insert was rolled back with the job.
    expect(database.db.select().from(smbShares).all()).toHaveLength(1);
    // Beyond ASCII too, which SQLite's lower() doesn't fold.
    addJob("j3", "Zdjęcia");
    expect(findSyncJobIdByName(database.db, "ZDJĘCIA")).toBe("j3");
  });

  it("updates the job and its share together", () => {
    addJob("j1", "Photos");

    expect(
      updateSyncJob(database.db, "j1", {
        job: { name: "Pictures", mirror: false, automaticSnapshots: false, excludes: [], updatedAt: at(5) },
        share: { address: "//nas/pictures", encryptedPassword: "blob2", updatedAt: at(5) },
      }),
    ).toBe(true);
    const row = getSyncJob(database.db, "j1");
    expect(row?.job).toMatchObject({ name: "Pictures", mirror: false, automaticSnapshots: false, excludes: [], updatedAt: at(5) });
    expect(row?.share).toMatchObject({ address: "//nas/pictures", username: "me", encryptedPassword: "blob2", updatedAt: at(5) });
    expect(updateSyncJob(database.db, "nope", { job: { name: "x" } })).toBe(false);
  });

  it("deletes the job and its share; its runs keep the job name", () => {
    addJob("j1", "Photos");
    addRun("r1", { status: "succeeded", endedAt: at(1) });

    expect(deleteSyncJob(database.db, "j1")).toBe(true);
    expect(deleteSyncJob(database.db, "j1")).toBe(false);
    expect(getSyncJob(database.db, "j1")).toBeUndefined();
    expect(database.db.select().from(smbShares).all()).toEqual([]);
    expect(getSyncRun(database.db, "r1")).toMatchObject({ jobId: null, jobName: "Photos" });
  });
});

describe("scheduled jobs", () => {
  const daily = { kind: "daily", time: "02:00" } as const;

  it("lists only the enabled jobs with a schedule, by name, on a pool, a disk or by id", () => {
    addJob("j1", "photos");
    addJob("j2", "Archive", "p2");
    addJob("j3", "Music");
    addJob("j4", "Disabled");
    updateSyncJob(database.db, "j1", { job: { schedule: daily, scheduleSetAt: at(1) } });
    updateSyncJob(database.db, "j2", { job: { schedule: { kind: "weekly", weekdays: [1, 5], time: "03:00" } } });
    updateSyncJob(database.db, "j4", { job: { schedule: daily, enabled: false } });

    expect(listScheduledJobs(database.db)).toEqual([
      { id: "j2", name: "Archive", poolId: "p2", schedule: { kind: "weekly", weekdays: [1, 5], time: "03:00" }, scheduleSetAt: null },
      { id: "j1", name: "photos", poolId: "p1", schedule: daily, scheduleSetAt: at(1) },
    ]);
    expect(listScheduledJobs(database.db, { diskId: "d1" }).map((job) => job.id)).toEqual(["j1"]);
    expect(listScheduledJobs(database.db, { poolId: "p2" }).map((job) => job.id)).toEqual(["j2"]);
    expect(listScheduledJobs(database.db, { jobId: "j2" }).map((job) => job.id)).toEqual(["j2"]);
    expect(listScheduledJobs(database.db, { jobId: "j3" })).toEqual([]);
    expect(listScheduledJobs(database.db, { jobId: "j4" })).toEqual([]);

    updateSyncJob(database.db, "j1", { job: { schedule: null } });
    expect(listScheduledJobs(database.db).map((job) => job.id)).toEqual(["j2"]);
  });

  it("finds the latest scheduled time of a job's runs, whatever their status", () => {
    addJob("j1", "Photos");
    addJob("j2", "Music");
    expect(lastScheduledFor(database.db, "j1")).toBeUndefined();

    addRun("manual", { status: "succeeded", queuedAt: at(9) });
    expect(lastScheduledFor(database.db, "j1")).toBeUndefined();
    addRun("ran", { status: "succeeded", trigger: "schedule", scheduledFor: at(3) });
    addRun("missed", { status: "skipped", errorCode: "missed", trigger: "schedule", scheduledFor: at(5) });
    addRun("older", { status: "failed", trigger: "schedule", scheduledFor: at(1) });
    addRun("other-job", { jobId: "j2", trigger: "schedule", scheduledFor: at(8) });
    expect(lastScheduledFor(database.db, "j1")).toBe(at(5));

    addRun("queued", { trigger: "schedule", scheduledFor: at(7) });
    expect(lastScheduledFor(database.db, "j1")).toBe(at(7));
    expect(lastScheduledFor(database.db, "nope")).toBeUndefined();
  });

  it("refuses a second run for the same job and scheduled time, and allows any number without one", () => {
    addJob("j1", "Photos");
    addJob("j2", "Music");
    addRun("r1", { trigger: "schedule", scheduledFor: at(3), status: "succeeded" });

    expect(() => {
      addRun("r2", { trigger: "schedule", scheduledFor: at(3), status: "skipped" });
    }).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
    addRun("r3", { jobId: "j2", trigger: "schedule", scheduledFor: at(3) });
    addRun("r4", { trigger: "schedule", scheduledFor: at(4) });
    addRun("m1", { status: "succeeded" });
    addRun("m2", { status: "succeeded" });
    expect(getSyncRun(database.db, "r2")).toBeUndefined();
    expect(["r3", "r4", "m1", "m2"].map((id) => getSyncRun(database.db, id)?.id)).toEqual(["r3", "r4", "m1", "m2"]);
  });
});

describe("sync runs", () => {
  beforeEach(() => {
    addJob("j1", "Photos");
    addJob("j2", "Music");
  });

  it("stores the defaults of a new run", () => {
    addRun("r1");
    expect(getSyncRun(database.db, "r1")).toMatchObject({
      dryRun: false,
      keepAwake: false,
      steps: [],
      settings: null,
      helperSeq: 0,
      logSeq: 0,
      logTrimmed: 0,
      seenAt: null,
    });
  });

  it("lists the queue in queue order, insertion order breaking ties", () => {
    addRun("b", { queuedAt: at(2) });
    addRun("c", { queuedAt: at(1), jobId: "j2" });
    addRun("a", { queuedAt: at(2), jobId: "j2" });
    addRun("other-pool", { poolId: "p2", poolName: "pool-p2", queuedAt: at(0) });
    addRun("running", { status: "running", step: "copying", queuedAt: at(0) });

    expect(listQueuedRuns(database.db, "p1").map((row) => row.id)).toEqual(["c", "b", "a"]);
    expect(getRunningRun(database.db, "p1")?.id).toBe("running");
    expect(getRunningRun(database.db, "p2")).toBeUndefined();
    expect(listRunsWithStatus(database.db, ["queued", "running"]).map((row) => row.id)).toEqual(["other-pool", "running", "c", "b", "a"]);
    expect(findActiveRunForJob(database.db, "j1")?.id).toBe("b");
  });

  it("finds the last ended run of a job, of a pool and of a disk", () => {
    addRun("r1", { status: "succeeded", endedAt: at(3) });
    addRun("r2", { status: "failed", endedAt: at(5), jobId: "j2" });
    addRun("r3", { status: "running" });

    expect(lastEndedRunForJob(database.db, "j1")?.id).toBe("r1");
    expect(lastEndedRunIn(database.db, { poolId: "p1" })?.id).toBe("r2");
    expect(lastEndedRunIn(database.db, { diskId: "d1" })?.id).toBe("r2");
    expect(lastEndedRunIn(database.db, { poolId: "p2" })).toBeUndefined();
    expect(lastEndedRunIn(database.db, { diskId: "d2" })).toBeUndefined();
  });

  it("updates a run", () => {
    addRun("r1");
    updateSyncRun(database.db, "r1", {
      status: "running",
      steps: [{ step: "waking", startedAt: at(1), endedAt: null, outcome: null }],
      settings: { address: "//nas/photos", sourceSubpath: "", destinationPath: "x", mirror: true, excludes: [] },
    });
    expect(getSyncRun(database.db, "r1")).toMatchObject({
      status: "running",
      steps: [{ step: "waking", startedAt: at(1), endedAt: null, outcome: null }],
      settings: { destinationPath: "x" },
    });
  });

  it("pages newest first, with filters and counts within the job, pool and disk", () => {
    addRun("q", { queuedAt: at(9) });
    addRun("f1", { status: "failed", queuedAt: at(8) });
    addRun("s", { status: "skipped", queuedAt: at(7) });
    addRun("dry", { status: "succeeded", dryRun: true, queuedAt: at(6) });
    addRun("f2", { status: "failed", queuedAt: at(5), jobId: "j2" });
    addRun("d2", { status: "succeeded", queuedAt: at(4), poolId: "p2", poolName: "pool-p2" });

    const first = listRunsPage(database.db, { filter: "all", page: 1, pageSize: 4 });
    expect(first.rows.map((row) => row.id)).toEqual(["q", "f1", "s", "dry"]);
    expect(first.total).toBe(6);
    expect(first.counts).toEqual({ all: 6, active: 1, failed: 2, skipped: 1, "dry-run": 1, notices: 3 });
    expect(listRunsPage(database.db, { filter: "all", page: 2, pageSize: 4 }).rows.map((row) => row.id)).toEqual(["f2", "d2"]);

    const failed = listRunsPage(database.db, { filter: "failed", jobId: "j1", page: 1, pageSize: 50 });
    expect(failed.rows.map((row) => row.id)).toEqual(["f1"]);
    expect(failed.total).toBe(1);
    expect(failed.counts).toEqual({ all: 5, active: 1, failed: 1, skipped: 1, "dry-run": 1, notices: 2 });

    expect(listRunsPage(database.db, { filter: "active", diskId: "d1", page: 1, pageSize: 50 }).rows.map((row) => row.id)).toEqual(["q"]);
    expect(listRunsPage(database.db, { filter: "dry-run", page: 1, pageSize: 50 }).rows.map((row) => row.id)).toEqual(["dry"]);
    expect(listRunsPage(database.db, { filter: "all", diskId: "d2", page: 1, pageSize: 50 }).counts.all).toBe(1);
    expect(listRunsPage(database.db, { filter: "all", poolId: "p1", page: 1, pageSize: 50 }).counts.all).toBe(5);
  });

  it("counts unseen notices and marks runs seen", () => {
    addRun("failed", { status: "failed", endedAt: at(1) });
    addRun("skipped", { status: "skipped", errorCode: "missed", endedAt: at(1) });
    addRun("warned", { status: "succeeded", warningCode: "files-vanished", warningMessage: "w", endedAt: at(1) });
    addRun("cancelled-warned", { status: "cancelled", warningCode: "unmount-failed", warningMessage: "w", endedAt: at(1) });
    addRun("clean", { status: "succeeded", endedAt: at(1) });
    addRun("running", { status: "running", warningCode: "files-vanished", warningMessage: "w" });

    const notices = () => listRunsPage(database.db, { filter: "notices", page: 1, pageSize: 50 });
    expect(countUnseenNotices(database.db)).toBe(4);
    expect(
      notices()
        .rows.map((row) => row.id)
        .toSorted(),
    ).toEqual(["cancelled-warned", "failed", "skipped", "warned"]);
    expect(notices().counts.notices).toBe(4);
    expect(markRunsSeen(database.db, { runIds: ["failed", "running"] }, at(2))).toBe(1);
    expect(countUnseenNotices(database.db)).toBe(3);
    expect(notices().rows.map((row) => row.id)).not.toContain("failed");
    expect(notices().total).toBe(3);
    expect(markRunsSeen(database.db, { runIds: ["failed"] }, at(3))).toBe(0);
    expect(getSyncRun(database.db, "failed")?.seenAt).toBe(at(2));
    expect(getSyncRun(database.db, "running")?.seenAt).toBeNull();

    expect(markRunsSeen(database.db, { all: true }, at(4))).toBe(4);
    expect(countUnseenNotices(database.db)).toBe(0);
    expect(markRunsSeen(database.db, { runIds: [] }, at(5))).toBe(0);
  });
});

describe("pool scope", () => {
  beforeEach(() => {
    // Disk three holds two Pools; a Mirror spans Disks one and two.
    addDiskWithPools("d3", "Disk three", ["p3a", "p3b"]);
    addDisk(
      database.db,
      {
        disk: {
          id: "d4",
          label: "Disk four",
          usbVendor: "0781",
          usbProduct: "5583",
          usbSerial: "d4",
          usbPort: "2-2",
          usbModel: null,
          sizeBytes: null,
        },
        pools: [],
      },
      NOW,
    );
    database.sqlite
      .prepare("INSERT INTO pools (id, name, guid, layout, created_at, updated_at) VALUES ('pm', 'mirror', 'guid-pm', 'mirror', ?, ?)")
      .run(NOW, NOW);
    database.sqlite.prepare("INSERT INTO pool_members (pool_id, disk_id, vdev_guid) VALUES ('pm', 'd2', 'vm2'), ('pm', 'd1', 'vm1')").run();
    addJob("j1", "One", "p1");
    addJob("j2", "Two", "p2");
    addJob("j3a", "Three A", "p3a");
    addJob("j3b", "Three B", "p3b");
    addJob("jm", "Mirror", "pm");
    for (const id of ["j1", "j2", "j3a", "j3b", "jm"])
      updateSyncJob(database.db, id, { job: { schedule: { kind: "daily", time: "02:00" } } });
  });

  it("lists the jobs of every Pool on a Disk, of one Pool, or of a Pool on a Disk", () => {
    const jobs = (scope: { poolId?: string; diskId?: string }) => listSyncJobs(database.db, scope).map((row) => row.job.id);
    expect(jobs({ diskId: "d3" })).toEqual(["j3a", "j3b"]);
    expect(jobs({ diskId: "d1" })).toEqual(["jm", "j1"]);
    expect(jobs({ diskId: "d4" })).toEqual([]);
    expect(jobs({ poolId: "pm" })).toEqual(["jm"]);
    expect(jobs({ poolId: "pm", diskId: "d2" })).toEqual(["jm"]);
    expect(jobs({ poolId: "p1", diskId: "d2" })).toEqual([]);
    expect(listScheduledJobs(database.db, { diskId: "d3" }).map((job) => job.id)).toEqual(["j3a", "j3b"]);
    expect(listScheduledJobs(database.db, { diskId: "d2" }).map((job) => job.id)).toEqual(["jm", "j2"]);
  });

  it("gives a Mirror's job its disks' labels, by label", () => {
    expect(getSyncJob(database.db, "jm")).toMatchObject({ poolName: "mirror", diskLabel: "Disk one, Disk two" });
  });

  it("scopes runs to every Pool on a Disk", () => {
    addRun("r3a", { jobId: "j3a", poolId: "p3a", poolName: "pool-p3a", status: "succeeded", startedAt: at(1), endedAt: at(2) });
    addRun("r3b", { jobId: "j3b", poolId: "p3b", poolName: "pool-p3b", status: "failed", startedAt: at(3), endedAt: at(4) });
    addRun("rm", { jobId: "jm", poolId: "pm", poolName: "mirror", status: "succeeded", startedAt: at(5), endedAt: at(6) });
    addRun("r1", { status: "succeeded", startedAt: at(7), endedAt: at(8) });

    const page = (scope: { poolId?: string; diskId?: string }) =>
      listRunsPage(database.db, { filter: "all", page: 1, pageSize: 50, ...scope }).rows.map((row) => row.id);
    expect(page({ diskId: "d3" })).toEqual(["r3b", "r3a"]);
    expect(page({ diskId: "d2" })).toEqual(["rm"]);
    expect(page({ diskId: "d1" }).toSorted()).toEqual(["r1", "rm"]);
    expect(lastEndedRunIn(database.db, { diskId: "d3" })?.id).toBe("r3b");
    expect(lastEndedRunIn(database.db, { diskId: "d2" })?.id).toBe("rm");
    expect(lastEndedRunIn(database.db, { diskId: "d4" })).toBeUndefined();
    const window = (scope: { poolId?: string; diskId?: string }) =>
      listRunsInWindow(database.db, { from: at(0), to: at(30), now: at(30), ...scope }).map((row) => row.id);
    expect(window({ diskId: "d3" })).toEqual(["r3a", "r3b"]);
    expect(window({ diskId: "d1" })).toEqual(["rm", "r1"]);
    expect(window({ poolId: "p3b" })).toEqual(["r3b"]);
    expect(window({})).toEqual(["r3a", "r3b", "rm", "r1"]);
  });
});

describe("run log", () => {
  const limits = { maxLines: 1000, headLines: 10 };

  beforeEach(() => {
    addJob("j1", "Photos");
    addRun("r1", { status: "running", step: "copying" });
  });

  it("commits lines and the run patch together, and ignores a replayed batch", () => {
    const first = appendRunBatch(database.db, {
      runId: "r1",
      lines: [line(2), line(1)],
      runPatch: { progressBytes: 100, progressPercent: 12.5, currentFile: "a.jpg" },
      limits,
    });
    expect(first.inserted.map((row) => row.seq)).toEqual([1, 2]);
    expect(getSyncRun(database.db, "r1")).toMatchObject({ logSeq: 2, progressBytes: 100, progressPercent: 12.5, currentFile: "a.jpg" });

    const again = appendRunBatch(database.db, { runId: "r1", lines: [line(1), line(2)], limits });
    expect(again.inserted).toEqual([]);
    expect(storedSeqs("r1")).toEqual([1, 2]);

    const mixed = appendRunBatch(database.db, { runId: "r1", lines: [line(2), line(3)], limits });
    expect(mixed.inserted.map((row) => row.seq)).toEqual([3]);
    expect(getSyncRun(database.db, "r1")?.logSeq).toBe(3);
  });

  it("never moves log_seq backwards", () => {
    appendRunBatch(database.db, { runId: "r1", lines: [line(5)], limits });
    appendRunBatch(database.db, { runId: "r1", lines: [line(3)], limits });
    expect(getSyncRun(database.db, "r1")?.logSeq).toBe(5);
  });

  it("rolls the lines back when the run patch fails", () => {
    expect(() =>
      appendRunBatch(database.db, {
        runId: "r1",
        lines: [line(1)],
        // A run's pool must exist.
        runPatch: { poolId: "no-such-pool" },
        limits,
      }),
    ).toThrow(/foreign key/i);
    expect(storedSeqs("r1")).toEqual([]);
    expect(getSyncRun(database.db, "r1")?.logSeq).toBe(0);
  });

  describe("the cap", () => {
    const small = { maxLines: 10, headLines: 4 };

    it("keeps the head and the newest lines, and every error while errors fit", () => {
      const lines = Array.from({ length: 16 }, (_, index) => line(index + 1, [6, 8].includes(index + 1) ? "error" : "copied"));
      appendRunBatch(database.db, { runId: "r1", lines, limits: small });

      // 6 over: the oldest non-errors after the head (5, 7, 9, 10, 11, 12) go.
      expect(storedSeqs("r1")).toEqual([1, 2, 3, 4, 6, 8, 13, 14, 15, 16]);
      expect(getSyncRun(database.db, "r1")).toMatchObject({ logTrimmed: 6, logSeq: 16 });

      appendRunBatch(database.db, { runId: "r1", lines: [line(17)], limits: small });
      expect(storedSeqs("r1")).toEqual([1, 2, 3, 4, 6, 8, 14, 15, 16, 17]);
      expect(getSyncRun(database.db, "r1")?.logTrimmed).toBe(7);
    });

    it("trims the oldest errors after the head once only errors are left after it", () => {
      const lines = [
        ...Array.from({ length: 4 }, (_, index) => line(index + 1, "info")),
        ...Array.from({ length: 8 }, (_, index) => line(index + 5, "error")),
        line(13, "copied"),
      ];
      appendRunBatch(database.db, { runId: "r1", lines, limits: small });

      // 13 lines, 3 over: the one non-error (13) goes, then the two oldest errors after the head (5, 6).
      expect(storedSeqs("r1")).toEqual([1, 2, 3, 4, 7, 8, 9, 10, 11, 12]);
      expect(getSyncRun(database.db, "r1")?.logTrimmed).toBe(3);
    });

    it("does nothing under the cap", () => {
      appendRunBatch(database.db, { runId: "r1", lines: [line(1), line(2)], limits });
      expect(trimRunLog(database.db, "r1", small)).toBe(0);
      expect(getSyncRun(database.db, "r1")?.logTrimmed).toBe(0);
    });
  });

  describe("listRunLog", () => {
    beforeEach(() => {
      const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, (index + 1) % 3 === 0 ? "error" : "copied"));
      appendRunBatch(database.db, { runId: "r1", lines, limits });
    });

    it("gives the newest lines oldest first", () => {
      expect(seqs({ limit: 3, errorsOnly: false })).toEqual({ seqs: [8, 9, 10], hasOlder: true });
      expect(seqs({ limit: 50, errorsOnly: false })).toEqual({ seqs: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], hasOlder: false });
    });

    it("pages forward after a seq", () => {
      expect(seqs({ after: 4, limit: 3, errorsOnly: false })).toEqual({ seqs: [5, 6, 7], hasOlder: true });
      expect(seqs({ after: 0, limit: 2, errorsOnly: false })).toEqual({ seqs: [1, 2], hasOlder: false });
      expect(seqs({ after: 10, limit: 2, errorsOnly: false })).toEqual({ seqs: [], hasOlder: true });
    });

    it("pages back before a seq", () => {
      expect(seqs({ before: 8, limit: 3, errorsOnly: false })).toEqual({ seqs: [5, 6, 7], hasOlder: true });
      expect(seqs({ before: 3, limit: 3, errorsOnly: false })).toEqual({ seqs: [1, 2], hasOlder: false });
    });

    it("filters to errors", () => {
      expect(seqs({ limit: 2, errorsOnly: true })).toEqual({ seqs: [6, 9], hasOlder: true });
      expect(seqs({ before: 6, limit: 2, errorsOnly: true })).toEqual({ seqs: [3], hasOlder: false });
      expect(seqs({ after: 3, limit: 5, errorsOnly: true })).toEqual({ seqs: [6, 9], hasOlder: true });
    });
  });

  it("retention removes the lines of runs that ended before the cutoff and keeps their rows", () => {
    addRun("old", { status: "succeeded", endedAt: at(1) });
    addRun("new", { status: "failed", endedAt: at(30) });
    appendRunBatch(database.db, { runId: "old", lines: [line(1), line(2)], limits });
    appendRunBatch(database.db, { runId: "new", lines: [line(1)], limits });
    appendRunBatch(database.db, { runId: "r1", lines: [line(1)], limits });

    expect(removeLogsOfRunsEndedBefore(database.db, at(10), at(40))).toBe(1);
    expect(storedSeqs("old")).toEqual([]);
    expect(storedSeqs("new")).toEqual([1]);
    expect(storedSeqs("r1")).toEqual([1]);
    expect(getSyncRun(database.db, "old")).toMatchObject({ status: "succeeded", logSeq: 2, logRemovedAt: at(40) });
    expect(removeLogsOfRunsEndedBefore(database.db, at(10), at(50))).toBe(0);
    expect(getSyncRun(database.db, "old")?.logRemovedAt).toBe(at(40));
  });
});
