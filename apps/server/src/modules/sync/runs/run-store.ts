import type { RunDetail, RunError, RunLogKind, RunStep, RunStepOutcome, RunWarning } from "@notlost/contracts";
import type { Db, NewSyncRun, NewSyncRunLogLine, SyncRunChange, SyncRunLogRow, SyncRunRow } from "@notlost/core";
import { appendRunBatch, getSyncRun, insertSyncRun } from "@notlost/core";
import type { Clock } from "../../../clock.ts";
import { poolDiskIdsIn, type PoolDiskIds } from "../pool-disks.ts";
import { toRunDetail, toRunSummary } from "../views.ts";
import { runLogLimits } from "./limits.ts";
import type { RunEvents } from "./run-events.ts";
import { closeOpenStep } from "./steps.ts";

export interface ServerLine {
  readonly kind: RunLogKind;
  readonly text: string;
}

/** How a run ended, for its final row. */
export interface RunEnding {
  readonly status: "succeeded" | "failed" | "cancelled";
  /** The outcome of the step still open. */
  readonly stepOutcome: RunStepOutcome;
  readonly error?: RunError;
  readonly warning?: RunWarning | null;
  readonly exitCode?: number | null;
  readonly filesCopied?: number | null;
  readonly bytesCopied?: number | null;
  readonly filesDeleted?: number | null;
  readonly snapshotName?: string | null;
  readonly snapshotDataset?: string | null;
}

function endLine(ending: RunEnding): ServerLine {
  if (ending.status === "succeeded") return { kind: "info", text: "The run succeeded." };
  if (ending.status === "cancelled") return { kind: "info", text: "The run was cancelled." };
  return { kind: "error", text: ending.error?.message ?? "The run failed." };
}

/**
 * The run rows and the server's own log lines. Every write commits first and publishes after (platform 0011); the
 * lines rsync reports go through `CopyLog`.
 */
export class RunStore {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #events: RunEvents;
  readonly #plannedSteps: (row: SyncRunRow) => RunStep[];
  readonly #diskIds: PoolDiskIds;

  constructor(db: Db, clock: Clock, events: RunEvents, plannedSteps: (row: SyncRunRow) => RunStep[]) {
    this.#db = db;
    this.#clock = clock;
    this.#events = events;
    this.#plannedSteps = plannedSteps;
    this.#diskIds = poolDiskIdsIn(db);
  }

  /** A run being worked on always has its row: runs are never deleted. */
  row(runId: string): SyncRunRow {
    const row = getSyncRun(this.#db, runId);
    if (row === undefined) throw new Error(`The run ${runId} has no row.`);
    return row;
  }

  detail(row: SyncRunRow): RunDetail {
    return toRunDetail(row, this.#plannedSteps(row), this.#diskIds);
  }

  insertQueued(run: NewSyncRun): SyncRunRow {
    insertSyncRun(this.#db, run);
    return this.write(run.id, [{ kind: "info", text: run.trigger === "schedule" ? "Queued by the schedule." : "Queued by hand." }]);
  }

  insertEnded(run: NewSyncRun): SyncRunRow {
    const row = insertSyncRun(this.#db, run);
    this.#publishEnded(row);
    return row;
  }

  /** Server lines after the newest stored one and a change of the row, in one transaction; then both are published. */
  write(runId: string, lines: readonly ServerLine[], patch: SyncRunChange = {}): SyncRunRow {
    const row = this.#commit(runId, lines, patch);
    this.publishState(row);
    return row;
  }

  /** The final row and its last line; then the change, `onRunEnded` and the `end` activity. */
  end(runId: string, ending: RunEnding): SyncRunRow {
    const at = this.#now();
    const row = this.#commit(runId, [endLine(ending)], {
      status: ending.status,
      step: null,
      endedAt: at,
      steps: closeOpenStep(this.row(runId).steps, ending.stepOutcome, at),
      exitCode: ending.exitCode ?? null,
      filesCopied: ending.filesCopied ?? null,
      bytesCopied: ending.bytesCopied ?? null,
      filesDeleted: ending.filesDeleted ?? null,
      errorCode: ending.error?.code ?? null,
      errorMessage: ending.error?.message ?? null,
      warningCode: ending.warning?.code ?? null,
      warningMessage: ending.warning?.message ?? null,
      snapshotName: ending.snapshotName ?? null,
      snapshotDataset: ending.snapshotDataset ?? null,
      progressBytes: null,
      progressPercent: null,
      progressRate: null,
      progressFiles: null,
      progressDeleted: null,
      currentFile: null,
    });
    this.#publishEnded(row);
    return row;
  }

  /** Commits copied lines with the row's progress in one transaction and publishes the lines that were new. */
  commitBatch(runId: string, lines: readonly NewSyncRunLogLine[], patch: SyncRunChange): void {
    const { inserted } = appendRunBatch(this.#db, { runId, lines, runPatch: patch, limits: runLogLimits });
    this.#publishLines(runId, inserted);
  }

  publishState(row: SyncRunRow): void {
    this.#events.change(toRunSummary(row, this.#diskIds));
    this.#events.activity(row.id, { type: "state", run: this.detail(row) });
  }

  /** The row's progress, after its batch was committed. */
  publishProgress(row: SyncRunRow): void {
    const summary = toRunSummary(row, this.#diskIds);
    if (summary.progress !== null) this.#events.activity(row.id, { type: "progress", progress: summary.progress, logSeq: row.logSeq });
    this.#events.change(summary);
  }

  #commit(runId: string, lines: readonly ServerLine[], patch: SyncRunChange): SyncRunRow {
    const at = this.#now();
    // Server lines are never written while rsync's lines arrive, so the newest stored seq is the last one used.
    const newest = this.row(runId).logSeq;
    this.commitBatch(
      runId,
      lines.map((line, index) => ({ seq: newest + index + 1, at, kind: line.kind, text: line.text })),
      patch,
    );
    return this.row(runId);
  }

  #publishLines(runId: string, inserted: readonly SyncRunLogRow[]): void {
    for (const line of inserted) {
      this.#events.activity(runId, { type: "log", line: { seq: line.seq, at: line.at, kind: line.kind, text: line.text } });
    }
  }

  #publishEnded(row: SyncRunRow): void {
    const run = this.detail(row);
    // The ended state first, so a full-state client never sees a stale `run.state` after `run.ended`.
    this.#events.change(toRunSummary(row, this.#diskIds));
    this.#events.ended({ run });
    this.#events.activity(row.id, { type: "end", run });
  }

  #now(): string {
    return this.#clock().toISOString();
  }
}
