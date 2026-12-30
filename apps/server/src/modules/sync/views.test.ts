import { jobDetailSchema, runDetailSchema, runSummarySchema, type RunStep } from "@notlost/contracts";
import type { SyncJobWithShare, SyncRunRow } from "@notlost/core";
import { describe, expect, it } from "vitest";
import type { PoolDiskIds } from "./pool-disks.ts";
import { toJobDetail, toRunDetail, toRunSummary } from "./views.ts";

const AT = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-01T00:05:00.000Z";
const PLANNED: RunStep[] = ["queued", "waking", "mounting", "copying", "finishing"];
/** Pool `p1` sits on Disks `d1` and `d2`. */
const DISKS: PoolDiskIds = (poolId) => (poolId === "p1" ? ["d1", "d2"] : []);

function run(overrides: Partial<SyncRunRow> = {}): SyncRunRow {
  return {
    id: "r1",
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    poolName: "tank",
    diskLabel: "Disk one, Disk two",
    trigger: "manual",
    dryRun: false,
    keepAwake: false,
    scheduledFor: null,
    status: "queued",
    step: "queued",
    steps: [],
    queuedAt: AT,
    startedAt: null,
    endedAt: null,
    settings: null,
    helperHandle: null,
    helperSeq: 0,
    mountId: null,
    copySeqBase: null,
    filesCopied: null,
    bytesCopied: null,
    filesDeleted: null,
    exitCode: null,
    errorCode: null,
    errorMessage: null,
    warningCode: null,
    warningMessage: null,
    snapshotName: null,
    snapshotDataset: null,
    progressBytes: null,
    progressPercent: null,
    progressRate: null,
    progressFiles: null,
    progressDeleted: null,
    currentFile: null,
    logSeq: 0,
    logTrimmed: 0,
    logRemovedAt: null,
    seenAt: null,
    ...overrides,
  };
}

const ended: Partial<SyncRunRow> = {
  startedAt: AT,
  endedAt: LATER,
  step: null,
  steps: [{ step: "queued", startedAt: AT, endedAt: AT, outcome: "done" }],
};

describe("run views", () => {
  it("maps a queued run", () => {
    const detail = runDetailSchema.parse(toRunDetail(run(), PLANNED, DISKS));
    expect(detail).toMatchObject({
      status: "queued",
      error: null,
      skipReason: null,
      warning: null,
      progress: null,
      notice: false,
      seen: false,
    });
    expect(detail.plannedSteps).toEqual(PLANNED);
    expect(detail).toMatchObject({ poolId: "p1", poolName: "tank", diskLabel: "Disk one, Disk two", diskIds: ["d1", "d2"] });
  });

  it("maps a running copy with its progress, clamping the percent", () => {
    const row = run({
      status: "running",
      step: "copying",
      startedAt: AT,
      steps: [{ step: "copying", startedAt: AT, endedAt: null, outcome: null }],
      settings: { address: "//nas/photos", sourceSubpath: "", destinationPath: "backups", mirror: true, excludes: ["*.tmp"] },
      progressBytes: 2048,
      progressPercent: 104.2,
      progressRate: 512,
      progressFiles: 3,
      currentFile: "a.jpg",
      logSeq: 12,
    });
    const detail = runDetailSchema.parse(toRunDetail(row, PLANNED, DISKS));
    expect(detail.progress).toEqual({ bytes: 2048, percent: 100, bytesPerSecond: 512, files: 3, deleted: 0, currentFile: "a.jpg" });
    expect(detail.settings?.excludes).toEqual(["*.tmp"]);
    // Stored before the setting existed.
    expect(detail.settings?.automaticSnapshots).toBe(true);
    const off = { ...row, settings: row.settings && { ...row.settings, automaticSnapshots: false } };
    expect(toRunDetail(off, PLANNED, DISKS).settings?.automaticSnapshots).toBe(false);
    expect(detail.notice).toBe(false);
  });

  it("gives no progress while not copying", () => {
    expect(toRunSummary(run({ status: "running", step: "mounting", progressBytes: 10 }), DISKS).progress).toBeNull();
  });

  it("maps a failed run as a notice until seen", () => {
    const row = run({ ...ended, status: "failed", errorCode: "rsync-failed", errorMessage: "rsync exited 23", exitCode: 23 });
    expect(runDetailSchema.parse(toRunDetail(row, PLANNED, DISKS))).toMatchObject({
      error: { code: "rsync-failed", message: "rsync exited 23" },
      exitCode: 23,
      notice: true,
    });
    expect(toRunSummary({ ...row, seenAt: LATER }, DISKS).notice).toBe(false);
    expect(toRunSummary({ ...row, errorCode: "something-new" }, DISKS).error?.code).toBe("failed");
  });

  it("maps a skipped run with its reason and no error", () => {
    const row = run({ ...ended, trigger: "schedule", scheduledFor: AT, status: "skipped", errorCode: "missed" });
    expect(runSummarySchema.parse(toRunSummary(row, DISKS))).toMatchObject({ skipReason: "missed", error: null, notice: true });
  });

  it("maps a succeeded run with a warning", () => {
    const row = run({
      ...ended,
      status: "succeeded",
      warningCode: "files-vanished",
      warningMessage: "Some files vanished.",
      filesCopied: 4,
      bytesCopied: 100,
      filesDeleted: 0,
      exitCode: 24,
      logRemovedAt: LATER,
    });
    expect(runDetailSchema.parse(toRunDetail(row, PLANNED, DISKS))).toMatchObject({
      warning: { code: "files-vanished", message: "Some files vanished." },
      error: null,
      notice: true,
    });
  });
});

describe("job views", () => {
  const job: SyncJobWithShare = {
    job: {
      id: "j1",
      name: "Photos",
      shareId: "s1",
      sourceSubpath: "",
      poolId: "p1",
      destinationPath: "backups",
      mirror: true,
      automaticSnapshots: true,
      excludes: [],
      enabled: true,
      schedule: { kind: "weekly", weekdays: [1, 4], time: "02:00" },
      scheduleSetAt: AT,
      createdAt: AT,
      updatedAt: AT,
    },
    share: { id: "s1", address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: AT, updatedAt: AT },
    poolName: "tank",
    diskLabel: "Disk one, Disk two",
  };

  it("maps a job with its runs and never its password", () => {
    const detail = jobDetailSchema.parse(
      toJobDetail(job, { activeRun: run(), lastRun: run({ ...ended, id: "r0", status: "succeeded" }) }, "2026-11-20T01:00:00.000Z", DISKS),
    );
    expect(detail).toMatchObject({
      address: "//nas/photos",
      poolId: "p1",
      poolName: "tank",
      diskLabel: "Disk one, Disk two",
      diskIds: ["d1", "d2"],
      passwordSet: true,
    });
    expect(detail).toMatchObject({
      schedule: { kind: "weekly", weekdays: [1, 4], time: "02:00" },
      nextRunAt: "2026-11-20T01:00:00.000Z",
    });
    expect(detail.activeRun?.id).toBe("r1");
    expect(detail.lastRun?.id).toBe("r0");
    expect(
      toJobDetail({ ...job, share: { ...job.share, encryptedPassword: "" } }, { activeRun: undefined, lastRun: undefined }, null, DISKS),
    ).toMatchObject({
      passwordSet: false,
      activeRun: null,
      lastRun: null,
    });
  });

  it("reads a stored schedule that isn't valid as None", () => {
    const stored = { ...job, job: { ...job.job, schedule: { kind: "daily", time: "25:00" } as const } };
    expect(toJobDetail(stored, { activeRun: undefined, lastRun: undefined }, null, DISKS).schedule).toBeNull();
  });
});
