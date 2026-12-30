import type { DiskQueue, JobDetail, RunDetail, RunLogLine, RunPage, RunSummary, ScheduledRun, ScheduleTimeline } from "@notlost/contracts";

/** A RunSummary for tests: a running manual run "r1" of job "j1" (Photos) on disk "d1" (Backup A). */
export function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: "r1",
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    poolName: "tank",
    diskLabel: "Backup A",
    diskIds: ["d1"],
    trigger: "manual",
    dryRun: false,
    keepAwake: false,
    scheduledFor: null,
    status: "running",
    step: "copying",
    queuedAt: "2026-12-07T10:00:00.000Z",
    startedAt: "2026-12-07T10:00:05.000Z",
    endedAt: null,
    filesCopied: null,
    bytesCopied: null,
    filesDeleted: null,
    error: null,
    skipReason: null,
    warning: null,
    progress: null,
    notice: false,
    ...overrides,
  };
}

/** A run that ended: succeeded by default. */
export function makeEndedRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return makeRun({
    id: "r0",
    status: "succeeded",
    step: null,
    endedAt: "2026-12-07T10:05:00.000Z",
    filesCopied: 1204,
    bytesCopied: 3_200_000_000,
    filesDeleted: 3,
    ...overrides,
  });
}

export function makeRunDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    ...makeRun(),
    steps: [],
    plannedSteps: ["queued", "waking", "mounting", "copying", "finishing"],
    settings: null,
    exitCode: null,
    snapshotName: null,
    snapshotDataset: null,
    logSeq: 0,
    logTrimmed: 0,
    logRemovedAt: null,
    seen: true,
    ...overrides,
  };
}

/** A JobDetail for tests: "Photos", `//nas/photos` to Backup A › photos, idle, never run. */
export function makeJob(overrides: Partial<JobDetail> = {}): JobDetail {
  return {
    id: "j1",
    name: "Photos",
    address: "//nas/photos",
    username: "backup",
    sourceSubpath: "",
    poolId: "p1",
    poolName: "tank",
    diskLabel: "Backup A",
    diskIds: ["d1"],
    destinationPath: "photos",
    mirror: true,
    automaticSnapshots: true,
    excludes: [],
    enabled: true,
    schedule: null,
    nextRunAt: null,
    activeRun: null,
    lastRun: null,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
    passwordSet: true,
    ...overrides,
  };
}

export function summaryOfJob(job: JobDetail) {
  const { passwordSet: _passwordSet, ...summary } = job;
  return summary;
}

export function makeRunPage(runs: RunSummary[] = [], overrides: Partial<Omit<RunPage, "runs">> = {}): RunPage {
  return {
    runs,
    page: 1,
    pageCount: 1,
    counts: { all: runs.length, active: 0, failed: 0, skipped: 0, "dry-run": 0, notices: runs.filter((run) => run.notice).length },
    ...overrides,
  };
}

export function makeQueue(overrides: Partial<DiskQueue> = {}): DiskQueue {
  return { running: null, queued: [], ...overrides };
}

export function makeLogLine(seq: number, text = `line ${seq}`): RunLogLine {
  return { seq, at: "2026-12-07T10:00:10.000Z", kind: "copied", text };
}

/** The Schedule card's answer: a Day window around the test's now in the test machine's zone, empty by default. */
export function makeScheduleTimeline(overrides: Partial<ScheduleTimeline> = {}): ScheduleTimeline {
  const now = Date.now();
  return {
    timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    from: new Date(now - 12 * 3_600_000).toISOString(),
    to: new Date(now + 12 * 3_600_000).toISOString(),
    scheduled: [],
    runs: [],
    ...overrides,
  };
}

/** A scheduled run of "Photos" on "d1" an hour from now that takes an hour. */
export function makeScheduledRun(overrides: Partial<ScheduledRun> = {}): ScheduledRun {
  return {
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    diskIds: ["d1"],
    at: new Date(Date.now() + 3_600_000).toISOString(),
    expectedDurationMs: 3_600_000,
    ...overrides,
  };
}
