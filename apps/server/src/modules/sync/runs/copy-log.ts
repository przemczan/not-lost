import type { Db, NewSyncRunLogLine, SyncRunChange, SyncRunRow } from "@notlost/core";
import { listRunLog } from "@notlost/core";
import type { Clock } from "../../../clock.ts";
import type { RsyncRunEvent } from "../../../helper/index.ts";
import type { RunLogger, TimerHandle, Timers } from "./env.ts";
import { MIRROR_AUDIT_MAX_PATHS, RUN_LOG_BATCH_LINES, RUN_LOG_BATCH_MS, RUN_PROGRESS_INTERVAL_MS } from "./limits.ts";
import type { RunStore } from "./run-store.ts";

export interface CopyLogEnv {
  readonly db: Db;
  readonly clock: Clock;
  readonly timers: Timers;
  readonly store: RunStore;
  readonly logger: RunLogger;
}

/** Where a copy's bookkeeping starts: zero for a new copy, the stored row for a reattached one. */
export interface CopyStart {
  /** Helper event `h` is stored as log line `copySeqBase + h`. */
  readonly copySeqBase: number;
  readonly helperSeq: number;
  /** Helper seqs up to this one are already counted in `files`, `deleted` and `deletedPaths`. */
  readonly countedThrough: number;
  readonly files: number;
  readonly deleted: number;
  readonly deletedPaths: readonly string[];
  readonly bytes: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
  readonly currentFile: string | null;
}

export function freshCopy(copySeqBase: number): CopyStart {
  return {
    copySeqBase,
    helperSeq: 0,
    countedThrough: 0,
    files: 0,
    deleted: 0,
    deletedPaths: [],
    bytes: 0,
    percent: 0,
    bytesPerSecond: 0,
    currentFile: null,
  };
}

/** A copy that was going on when the server stopped, from its stored row and lines. */
export function resumedCopy(db: Db, row: SyncRunRow): CopyStart {
  const copySeqBase = row.copySeqBase ?? 0;
  return {
    copySeqBase,
    helperSeq: row.helperSeq,
    // The counters were committed with the lines, so every stored line is counted, whatever `helper_seq` says.
    countedThrough: Math.max(row.helperSeq, row.logSeq - copySeqBase),
    files: row.progressFiles ?? 0,
    deleted: row.progressDeleted ?? 0,
    deletedPaths: storedDeletedPaths(db, row.id, copySeqBase),
    bytes: row.progressBytes ?? 0,
    percent: row.progressPercent ?? 0,
    bytesPerSecond: row.progressRate ?? 0,
    currentFile: row.currentFile,
  };
}

const LOG_PAGE = 1000;

/** The first deleted paths among the run's stored lines after `afterSeq`. */
export function storedDeletedPaths(db: Db, runId: string, afterSeq: number): string[] {
  const paths: string[] = [];
  for (let after = afterSeq; ;) {
    const { lines } = listRunLog(db, runId, { after, limit: LOG_PAGE, errorsOnly: false });
    for (const line of lines) if (line.kind === "deleted" && paths.length < MIRROR_AUDIT_MAX_PATHS) paths.push(line.text);
    const last = lines.at(-1);
    if (last === undefined || paths.length >= MIRROR_AUDIT_MAX_PATHS) return paths;
    after = last.seq;
  }
}

/**
 * rsync's events for one run: buffered, then committed in one transaction per batch with the row's counters, and
 * published after the commit (platform 0011). The progress numbers join a batch at most once a second.
 */
export class CopyLog {
  readonly #env: CopyLogEnv;
  readonly #runId: string;
  readonly #copySeqBase: number;
  /** The newest helper seq taken in, stored or buffered; anything at or below it is a replay. */
  #countedThrough: number;
  readonly #deletedPaths: string[];
  #lines: NewSyncRunLogLine[] = [];
  #helperSeq: number;
  #committedHelperSeq: number;
  #files: number;
  #deleted: number;
  #bytes: number;
  #percent: number;
  #bytesPerSecond: number;
  #currentFile: string | null;
  #progressPending = false;
  #progressAt = Number.NEGATIVE_INFINITY;
  #timer: TimerHandle | undefined;

  constructor(env: CopyLogEnv, runId: string, start: CopyStart) {
    this.#env = env;
    this.#runId = runId;
    this.#copySeqBase = start.copySeqBase;
    this.#countedThrough = start.countedThrough;
    this.#deletedPaths = [...start.deletedPaths];
    this.#helperSeq = start.helperSeq;
    this.#committedHelperSeq = start.helperSeq;
    this.#files = start.files;
    this.#deleted = start.deleted;
    this.#bytes = start.bytes;
    this.#percent = start.percent;
    this.#bytesPerSecond = start.bytesPerSecond;
    this.#currentFile = start.currentFile;
  }

  /** The newest helper seq taken in: a reattach asks for the events after it. */
  get helperSeq(): number {
    return this.#helperSeq;
  }

  get files(): number {
    return this.#files;
  }

  get deleted(): number {
    return this.#deleted;
  }

  get bytes(): number {
    return this.#bytes;
  }

  /** The first deleted paths, for the `mirror-delete` audit entry. */
  get deletedPaths(): readonly string[] {
    return this.#deletedPaths;
  }

  push({ seq, event }: RsyncRunEvent): void {
    this.#helperSeq = Math.max(this.#helperSeq, seq);
    // A replayed event was taken in already: its line is stored (or trimmed) and counted, and its progress is stale.
    // Skipping it keeps a trimmed line from coming back and an attach with an overlapping `afterSeq` from counting twice.
    if (seq <= this.#countedThrough) return;
    this.#countedThrough = seq;
    if (event.type === "progress") {
      this.#bytes = Math.max(0, Math.round(event.bytes));
      this.#percent = event.percent;
      this.#bytesPerSecond = Math.max(0, Math.round(event.bytesPerSecond));
      this.#progressPending = true;
    } else {
      this.#lines.push({ seq: this.#copySeqBase + seq, at: this.#env.clock().toISOString(), kind: event.kind, text: event.text });
      if (event.kind === "copied") this.#currentFile = event.text;
      this.#count(event.kind, event.text);
    }
    if (this.#lines.length >= RUN_LOG_BATCH_LINES) this.flush();
    else this.#schedule();
  }

  /** Commits what is buffered. `final` writes the progress too, however recent the last one was. */
  flush(final = false): void {
    this.#unschedule();
    const progressDue = this.#progressPending && (final || this.#env.clock().getTime() - this.#progressAt >= RUN_PROGRESS_INTERVAL_MS);
    if (this.#lines.length === 0 && !progressDue && this.#helperSeq === this.#committedHelperSeq) return;

    const patch: SyncRunChange = {
      helperSeq: this.#helperSeq,
      progressFiles: this.#files,
      progressDeleted: this.#deleted,
      ...(progressDue
        ? { progressBytes: this.#bytes, progressPercent: this.#percent, progressRate: this.#bytesPerSecond, currentFile: this.#currentFile }
        : {}),
    };
    const lines = this.#lines;
    this.#lines = [];
    this.#env.store.commitBatch(this.#runId, lines, patch);
    this.#committedHelperSeq = this.#helperSeq;
    if (progressDue) {
      this.#progressPending = false;
      this.#progressAt = this.#env.clock().getTime();
      this.#env.store.publishProgress(this.#env.store.row(this.#runId));
    }
    if (this.#progressPending) this.#schedule();
  }

  /** The last batch, with the progress. */
  close(): void {
    this.#progressPending = true;
    this.flush(true);
  }

  #count(kind: "copied" | "deleted" | "error", text: string): void {
    if (kind === "copied") this.#files += 1;
    if (kind === "deleted") {
      this.#deleted += 1;
      if (this.#deletedPaths.length < MIRROR_AUDIT_MAX_PATHS) this.#deletedPaths.push(text);
    }
  }

  #schedule(): void {
    this.#timer ??= this.#env.timers.setTimeout(() => {
      this.#timer = undefined;
      try {
        this.flush();
      } catch (error) {
        this.#env.logger.error({ err: error, runId: this.#runId }, "A run's log batch could not be written");
      }
    }, RUN_LOG_BATCH_MS);
  }

  #unschedule(): void {
    if (this.#timer === undefined) return;
    this.#env.timers.clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
