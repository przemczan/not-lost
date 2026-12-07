import type { RsyncEvent, RsyncRun } from "@notlost/host";
import type { RsyncRunResult, RsyncRunSummary } from "@notlost/contracts";
import { toHelperFailure } from "../failure.ts";
import type { ManagedRun, RunEvent, RunRegistryView } from "../types.ts";

export interface RunRegistryOptions {
  readonly clock?: () => Date;
  /** Events kept per run. Default 10,000. */
  readonly bufferSize?: number;
  /** How long a finished run and its result are kept. Default 24 h. */
  readonly retentionMs?: number;
  /** Finished runs kept at most. Default 100. */
  readonly maxFinished?: number;
}

export interface StartedRunInfo {
  readonly pool: string;
  readonly destinationPath: string;
  readonly dryRun: boolean;
  /** Called once when the run ends, however it ends. */
  readonly onEnd: () => void;
}

const DEFAULT_BUFFER_SIZE = 10_000;
const DEFAULT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_FINISHED = 100;

function failedResult(error: unknown): RsyncRunResult {
  const { code, message } = toHelperFailure(error);
  return { exitCode: null, cancelled: false, stats: null, failure: { code, message } };
}

/** One run: its ring buffer, its subscribers and its result. Created by `RunRegistry.start`. */
class RunRecord implements ManagedRun {
  readonly handle = crypto.randomUUID();
  readonly info: StartedRunInfo;
  readonly startedAt: Date;
  finishedAt: Date | null = null;
  /** Order in which runs finished, to drop the oldest first. */
  finishOrder = 0;
  recorded: RsyncRunResult | null = null;
  readonly result: Promise<RsyncRunResult>;

  private readonly run: RsyncRun;
  private readonly bufferSize: number;
  private readonly buffer: RunEvent[] = [];
  private lastSeq = 0;
  private readonly wakers = new Set<() => void>();

  constructor(info: StartedRunInfo, run: RsyncRun, startedAt: Date, bufferSize: number, onFinished: (record: RunRecord) => void) {
    this.info = info;
    this.run = run;
    this.startedAt = startedAt;
    this.bufferSize = bufferSize;
    const drained = this.consume(run.events);
    this.result = run.result
      .then(
        (outcome): RsyncRunResult => ({ exitCode: outcome.exitCode, cancelled: outcome.cancelled, stats: outcome.stats, failure: null }),
        failedResult,
      )
      .then(async (outcome) => {
        await drained;
        this.recorded = outcome;
        onFinished(this);
        this.wake();
        return outcome;
      });
  }

  get isRunning(): boolean {
    return this.recorded === null;
  }

  get newestSeq(): number {
    return this.lastSeq;
  }

  cancel(): void {
    this.run.cancel();
  }

  async *events(afterSeq: number, signal: AbortSignal): AsyncGenerator<RunEvent> {
    let next = afterSeq + 1;
    while (!signal.aborted) {
      const oldest = this.lastSeq - this.buffer.length + 1;
      if (next < oldest) next = oldest;
      if (next <= this.lastSeq) {
        const event = this.buffer[next - oldest];
        next += 1;
        if (event !== undefined) yield event;
        continue;
      }
      if (!this.isRunning) return;
      await this.waitForChange(signal);
    }
  }

  private async consume(events: AsyncIterable<RsyncEvent>): Promise<void> {
    try {
      for await (const event of events) {
        this.lastSeq += 1;
        this.buffer.push({ seq: this.lastSeq, event });
        if (this.buffer.length > this.bufferSize) this.buffer.shift();
        this.wake();
      }
    } catch {
      // A broken event stream must not end the run's bookkeeping; the result still settles it.
    }
  }

  private wake(): void {
    const wakers = [...this.wakers];
    this.wakers.clear();
    for (const wake of wakers) wake();
  }

  private waitForChange(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        this.wakers.delete(done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      this.wakers.add(done);
      signal.addEventListener("abort", done, { once: true });
    });
  }
}

/** The runs the helper owns: they outlive the connection that started them. */
export class RunRegistry implements RunRegistryView {
  readonly options: RunRegistryOptions;
  private readonly clock: () => Date;
  private readonly bufferSize: number;
  private readonly retentionMs: number;
  private readonly maxFinished: number;
  private readonly records = new Map<string, RunRecord>();
  private finishCounter = 0;

  constructor(options: RunRegistryOptions = {}) {
    this.options = options;
    this.clock = options.clock ?? (() => new Date());
    this.bufferSize = options.bufferSize ?? DEFAULT_BUFFER_SIZE;
    this.retentionMs = options.retentionMs ?? DEFAULT_RETENTION_MS;
    this.maxFinished = options.maxFinished ?? DEFAULT_MAX_FINISHED;
  }

  start(info: StartedRunInfo, run: RsyncRun): ManagedRun {
    this.prune();
    let ended = false;
    const record = new RunRecord(info, run, this.clock(), this.bufferSize, (finished) => {
      finished.finishedAt = this.clock();
      finished.finishOrder = ++this.finishCounter;
      if (!ended) {
        ended = true;
        info.onEnd();
      }
    });
    this.records.set(record.handle, record);
    return record;
  }

  get(handle: string): ManagedRun | undefined {
    this.prune();
    return this.records.get(handle);
  }

  list(): RsyncRunSummary[] {
    this.prune();
    return [...this.records.values()].toReversed().map((record) => ({
      handle: record.handle,
      pool: record.info.pool,
      destinationPath: record.info.destinationPath,
      dryRun: record.info.dryRun,
      state: record.isRunning ? "running" : "finished",
      startedAt: record.startedAt.toISOString(),
      finishedAt: record.finishedAt?.toISOString() ?? null,
      lastSeq: record.newestSeq,
      result: record.recorded,
    }));
  }

  cancel(handle: string): boolean {
    const record = this.records.get(handle);
    if (record === undefined || !record.isRunning) return false;
    record.cancel();
    return true;
  }

  activeCount(): number {
    return [...this.records.values()].filter((record) => record.isRunning).length;
  }

  cancelAll(): void {
    for (const record of this.records.values()) if (record.isRunning) record.cancel();
  }

  /** Drops finished runs past retention, then the oldest finished beyond the cap. A running run is never dropped. */
  private prune(): void {
    const now = this.clock().getTime();
    const finished: RunRecord[] = [];
    for (const [handle, record] of this.records) {
      if (record.isRunning) continue;
      if (record.finishedAt !== null && now - record.finishedAt.getTime() >= this.retentionMs) this.records.delete(handle);
      else finished.push(record);
    }
    const excess = finished.length - this.maxFinished;
    if (excess <= 0) return;
    for (const record of finished.toSorted((a, b) => a.finishOrder - b.finishOrder).slice(0, excess)) this.records.delete(record.handle);
  }
}
