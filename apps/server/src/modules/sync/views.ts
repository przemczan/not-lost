import {
  runErrorCodes,
  runSkipReasonSchema,
  type JobDetail,
  type JobSummary,
  type RunDetail,
  type RunError,
  type RunErrorCode,
  type RunProgress,
  type RunSettings,
  type RunSkipReason,
  type RunStep,
  type RunSummary,
  type RunWarning,
} from "@notlost/contracts";
import type { StoredRunSettings, SyncJobWithShare, SyncRunRow } from "@notlost/core";
import type { PoolDiskIds } from "./pool-disks.ts";
import { readSchedule } from "./schedules/service.ts";

export interface JobRuns {
  readonly activeRun: SyncRunRow | undefined;
  readonly lastRun: SyncRunRow | undefined;
}

function isRunErrorCode(code: string): code is RunErrorCode {
  return (runErrorCodes as readonly string[]).includes(code);
}

function isActive(row: SyncRunRow): boolean {
  return row.status === "queued" || row.status === "running";
}

function runError(row: SyncRunRow): RunError | null {
  if (row.status !== "failed") return null;
  // A code this version doesn't know (a newer or older server wrote it) reads as the generic one.
  const code = row.errorCode !== null && isRunErrorCode(row.errorCode) ? row.errorCode : "failed";
  return { code, message: row.errorMessage ?? "" };
}

function skipReason(row: SyncRunRow): RunSkipReason | null {
  if (row.status !== "skipped") return null;
  const parsed = runSkipReasonSchema.safeParse(row.errorCode);
  return parsed.success ? parsed.data : null;
}

function runWarning(row: SyncRunRow): RunWarning | null {
  return row.warningCode === null ? null : { code: row.warningCode, message: row.warningMessage ?? "" };
}

function runProgress(row: SyncRunRow): RunProgress | null {
  if (row.status !== "running" || row.step !== "copying" || row.progressBytes === null) return null;
  return {
    bytes: Math.max(0, row.progressBytes),
    percent: Math.min(100, Math.max(0, row.progressPercent ?? 0)),
    bytesPerSecond: Math.max(0, row.progressRate ?? 0),
    files: row.progressFiles ?? 0,
    deleted: row.progressDeleted ?? 0,
    currentFile: row.currentFile,
  };
}

export function toRunSummary(row: SyncRunRow, diskIds: PoolDiskIds): RunSummary {
  const warning = runWarning(row);
  return {
    id: row.id,
    jobId: row.jobId,
    jobName: row.jobName,
    poolId: row.poolId,
    poolName: row.poolName,
    diskLabel: row.diskLabel,
    diskIds: diskIds(row.poolId),
    trigger: row.trigger,
    dryRun: row.dryRun,
    keepAwake: row.keepAwake,
    scheduledFor: row.scheduledFor,
    status: row.status,
    step: row.step,
    queuedAt: row.queuedAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    filesCopied: row.filesCopied,
    bytesCopied: row.bytesCopied,
    filesDeleted: row.filesDeleted,
    error: runError(row),
    skipReason: skipReason(row),
    warning,
    progress: runProgress(row),
    notice: row.seenAt === null && !isActive(row) && (row.status === "failed" || row.status === "skipped" || warning !== null),
  };
}

/** A run stored before the Automatic snapshots setting existed had it on. */
export function toRunSettings(stored: StoredRunSettings): RunSettings {
  return { ...stored, automaticSnapshots: stored.automaticSnapshots ?? true, excludes: [...stored.excludes] };
}

export function toRunDetail(row: SyncRunRow, plannedSteps: readonly RunStep[], diskIds: PoolDiskIds): RunDetail {
  return {
    ...toRunSummary(row, diskIds),
    steps: row.steps.map((record) => ({ ...record })),
    plannedSteps: [...plannedSteps],
    settings: row.settings === null ? null : toRunSettings(row.settings),
    exitCode: row.exitCode,
    snapshotName: row.snapshotName,
    snapshotDataset: row.snapshotDataset,
    logSeq: row.logSeq,
    logTrimmed: row.logTrimmed,
    logRemovedAt: row.logRemovedAt,
    seen: row.seenAt !== null,
  };
}

/** `nextRunAt` comes from the schedule service, which knows the host's time zone. */
export function toJobSummary(job: SyncJobWithShare, runs: JobRuns, nextRunAt: string | null, diskIds: PoolDiskIds): JobSummary {
  return {
    id: job.job.id,
    name: job.job.name,
    address: job.share.address,
    username: job.share.username,
    sourceSubpath: job.job.sourceSubpath,
    poolId: job.job.poolId,
    poolName: job.poolName,
    diskLabel: job.diskLabel,
    diskIds: diskIds(job.job.poolId),
    destinationPath: job.job.destinationPath,
    mirror: job.job.mirror,
    automaticSnapshots: job.job.automaticSnapshots,
    excludes: [...job.job.excludes],
    enabled: job.job.enabled,
    schedule: readSchedule(job.job.schedule),
    nextRunAt,
    activeRun: runs.activeRun === undefined ? null : toRunSummary(runs.activeRun, diskIds),
    lastRun: runs.lastRun === undefined ? null : toRunSummary(runs.lastRun, diskIds),
    createdAt: job.job.createdAt,
    updatedAt: job.job.updatedAt,
  };
}

/** Never the password: only whether one is saved. */
export function toJobDetail(job: SyncJobWithShare, runs: JobRuns, nextRunAt: string | null, diskIds: PoolDiskIds): JobDetail {
  return { ...toJobSummary(job, runs, nextRunAt, diskIds), passwordSet: job.share.encryptedPassword !== "" };
}
