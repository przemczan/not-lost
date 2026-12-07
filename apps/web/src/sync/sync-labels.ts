import type {
  IsoWeekday,
  RunErrorCode,
  RunSkipReason,
  RunStatus,
  RunStep,
  RunSummary,
  RunTrigger,
  RunWarning,
  Schedule,
} from "@notlost/contracts";
import { formatSize, type BadgeTone } from "../disks/index.ts";
import { MISSING_VALUE, type NoticeKind } from "../ui/index.ts";

export const runStatusLabels: Record<RunStatus, string> = {
  queued: "Queued",
  running: "Running",
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};

const runStatusTones: Record<RunStatus, BadgeTone> = {
  queued: "neutral",
  running: "info",
  succeeded: "success",
  failed: "danger",
  cancelled: "neutral",
  skipped: "warning",
};

export interface RunStatusBadgeContent {
  label: string;
  tone: BadgeTone;
}

/** The Status badge of a run: a run that succeeded with a warning keeps its status in the warning tone. */
export function runStatusBadge(run: Pick<RunSummary, "status" | "warning">): RunStatusBadgeContent {
  const tone = run.status === "succeeded" && run.warning !== null ? "warning" : runStatusTones[run.status];
  return { label: runStatusLabels[run.status], tone };
}

export const runTriggerLabels: Record<RunTrigger, string> = {
  manual: "Manual",
  schedule: "Schedule",
};

/** The steps as the Run screen's Timeline names them. */
export const runStepLabels: Record<RunStep, string> = {
  queued: "Queued",
  waking: "Waking disk",
  mounting: "Mounting share",
  copying: "Copying",
  snapshot: "Snapshot",
  pruning: "Pruning",
  finishing: "Finishing",
};

/** Why a run failed, and what to do, as a sentence. */
export const runErrorLabels: Record<RunErrorCode, string> = {
  "wake-failed": "The disk didn't wake. Check that it is plugged in and switched on, then run again.",
  locked: "The disk's pool is locked. Unlock it on the disk's page, then run again.",
  "share-mount-failed": "The share couldn't be mounted. Check its address, user name and password, and that the NAS is on.",
  "source-empty": "The share was empty, so nothing was copied or deleted. Check that the share and subfolder are right.",
  "partial-transfer": "Some files couldn't be copied. The log lists them.",
  "rsync-failed": "The copy failed. The log says why.",
  interrupted: "The run was cut off by a restart. Run again to continue: the files copied so far stay.",
  "helper-unavailable": "The NotLost helper isn't running on the server. Start it, then run again.",
  failed: "The run failed. The log says why.",
};

export const runSkipReasonLabels: Record<RunSkipReason, string> = {
  "already-running": "Already running",
  missed: "Missed while NotLost was stopped",
};

const runWarningLabels: Record<string, string> = {
  "files-vanished": "Some files vanished from the share while they were copied.",
  "unmount-failed": "The share couldn't be unmounted after the run.",
};

export function runWarningText(warning: RunWarning): string {
  return runWarningLabels[warning.code] ?? warning.message;
}

/** What went wrong in a run, as a sentence: its error, why it was skipped, or its warning; null when nothing did. */
export function runOutcomeText(run: Pick<RunSummary, "error" | "skipReason" | "warning">): string | null {
  if (run.error !== null) return runErrorLabels[run.error.code];
  if (run.skipReason !== null) return runSkipReasonLabels[run.skipReason];
  if (run.warning !== null) return runWarningText(run.warning);
  return null;
}

export interface RunNotice {
  kind: NoticeKind;
  /** What happened to the run: "failed". */
  outcome: string;
  /** "Photos failed". */
  title: string;
  text: string | null;
}

const noticeOutcomes: Record<NoticeKind, string> = {
  failed: "failed",
  skipped: "was skipped",
  warning: "succeeded with a warning",
};

function noticeKindOf(run: RunSummary): NoticeKind | null {
  if (run.status === "failed") return "failed";
  if (run.status === "skipped") return "skipped";
  return run.warning === null ? null : "warning";
}

/** The notice a run is while not marked seen: a failed run, a skipped one, or one that succeeded with a warning. */
export function runNotice(run: RunSummary): RunNotice | null {
  const kind = run.notice ? noticeKindOf(run) : null;
  if (kind === null) return null;
  const outcome = noticeOutcomes[kind];
  return { kind, outcome, title: `${run.jobName} ${outcome}`, text: runOutcomeText(run) };
}

/** "1 h 5 min", "3 min 20 s", "12 s"; an em dash without both ends. */
export function formatDuration(from: string | null, to: string | null): string {
  if (from === null || to === null) return MISSING_VALUE;
  const ms = Date.parse(to) - Date.parse(from);
  if (Number.isNaN(ms)) return MISSING_VALUE;
  return formatElapsed(ms);
}

export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0) return `${hours} h ${minutes} min`;
  if (minutes > 0) return `${minutes} min ${seconds % 60} s`;
  return `${seconds} s`;
}

export function formatSpeed(bytesPerSecond: number): string {
  return `${formatSize(bytesPerSecond)}/s`;
}

/** "1,204 files"; an em dash when not known. */
export function formatCount(count: number | null, unit: string): string {
  if (count === null) return MISSING_VALUE;
  return `${count.toLocaleString("en-GB")} ${count === 1 ? unit : `${unit}s`}`;
}

/** What was copied: "1,204 files · 3.2 GB"; an em dash before the run copied anything. */
export function formatCopied(run: Pick<RunSummary, "filesCopied" | "bytesCopied">): string {
  if (run.filesCopied === null && run.bytesCopied === null) return MISSING_VALUE;
  return `${formatCount(run.filesCopied, "file")} · ${formatSize(run.bytesCopied)}`;
}

/** The share and subfolder as one address: `//nas/photos/2024`. */
export function shareSource(job: { address: string; sourceSubpath: string }): string {
  return job.sourceSubpath === "" ? job.address : `${job.address}/${job.sourceSubpath}`;
}

/** ISO weekdays, Monday first. */
export const weekdayLabels: Record<IsoWeekday, string> = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun" };

/** "Daily at 02:00", "Mon, Thu at 02:00", "Monthly on day 15 at 02:00"; "None" without a schedule. */
export function describeSchedule(schedule: Schedule | null): string {
  if (schedule === null) return "None";
  if (schedule.kind === "daily") return `Daily at ${schedule.time}`;
  if (schedule.kind === "weekly")
    return `${schedule.weekdays.map((day) => weekdayLabels[day] ?? String(day)).join(", ")} at ${schedule.time}`;
  return `Monthly on day ${schedule.day} at ${schedule.time}`;
}
