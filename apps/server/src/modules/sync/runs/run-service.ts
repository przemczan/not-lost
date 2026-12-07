import { randomUUID } from "node:crypto";
import {
  RUNS_PAGE_SIZE,
  type DiskQueue,
  type ListRunsQuery,
  type MarkRunsSeenBody,
  type RunDetail,
  type RunError,
  type RunLogPage,
  type RunLogQuery,
  type RunPage,
  type RunSkipReason,
  type RunSummary,
} from "@notlost/contracts";
import type { Database, Db, SyncJobWithShare, SyncRunRow } from "@notlost/core";
import {
  countUnseenNotices,
  findActiveRunForJob,
  getRunningRun,
  getSyncJob,
  getSyncRun,
  inArray,
  lastEndedRunForDisk,
  lastEndedRunForJob,
  listQueuedRuns,
  listRunLog,
  listRunsPage,
  markRunsSeen,
  removeLogsOfRunsEndedBefore,
  syncRuns,
} from "@notlost/core";
import type { Clock } from "../../../clock.ts";
import type { HelperClient } from "../../../helper/index.ts";
import type { AuditLog } from "../../audit/audit-log.ts";
import type { NoticeRegistry } from "../../notices/notice-registry.ts";
import { SyncError, type AfterRunHook, type RunActivity, type RunEnded, type RunService, type StartRunOptions } from "../types.ts";
import { toRunSummary } from "../views.ts";
import { ActiveRun, type RunPhase } from "./active-run.ts";
import { storedDeletedPaths } from "./copy-log.ts";
import { DiskWorker } from "./disk-worker.ts";
import { silentLogger, systemTimers, type RunDisks, type RunLogger, type TimerHandle, type Timers } from "./env.ts";
import { INTERRUPTED } from "./exit-codes.ts";
import { cancelCopy, unmountShare } from "./helper-calls.ts";
import { resumeCopy, runFromQueue, type LifecycleEnv } from "./lifecycle.ts";
import { RETENTION_SWEEP_INTERVAL_MS, RUN_LOG_RETENTION_DAYS } from "./limits.ts";
import { auditMirrorDeletions } from "./mirror-audit.ts";
import { planRecovery } from "./recovery.ts";
import { RunEvents } from "./run-events.ts";
import { RunStore, type RunEnding } from "./run-store.ts";
import { plannedSteps } from "./steps.ts";

export interface RunServiceDeps {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: RunDisks;
  readonly audit: Pick<AuditLog, "record">;
  readonly notices: NoticeRegistry;
  readonly clock: Clock;
  /** Run and mount ids; the helper wants UUIDs. Default `crypto.randomUUID`. */
  readonly newId?: () => string;
  readonly timers?: Timers;
  readonly logger?: RunLogger;
  /** The job's next scheduled run, for the job an after-run hook sees. Default: none. */
  readonly nextRun?: (jobId: string) => string | null;
}

export interface RunEngine extends RunService {
  /** Resolves after `disks.ready`, once queued runs took their leases again and running runs reattached or failed. */
  readonly ready: Promise<void>;
  /** Stops the workers and timers and aborts the hooks; the helper keeps its copies. */
  close(): Promise<void>;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const ENDED_STATUSES = ["succeeded", "failed", "cancelled", "skipped"] as const;

/** The sync runs of sync 0003 to 0006: per-disk queues, the run lifecycle, cancel, recovery, logs and notices. */
export function createRunService(deps: RunServiceDeps): RunEngine {
  return new Runs(deps);
}

/** A copy found running at start, which goes first in its disk's queue. */
interface Resume {
  readonly run: ActiveRun;
  readonly row: SyncRunRow;
  readonly handle: string;
}

class Runs implements RunEngine {
  readonly ready: Promise<void>;
  readonly #db: Db;
  readonly #helper: HelperClient;
  readonly #disks: RunDisks;
  readonly #audit: Pick<AuditLog, "record">;
  readonly #clock: Clock;
  readonly #newId: () => string;
  readonly #timers: Timers;
  readonly #logger: RunLogger;
  readonly #events: RunEvents;
  readonly #store: RunStore;
  readonly #hooks = new Map<string, AfterRunHook>();
  readonly #active = new Map<string, ActiveRun>();
  readonly #workers = new Map<string, DiskWorker>();
  readonly #resumes = new Map<string, Resume[]>();
  readonly #closing = new AbortController();
  readonly #env: LifecycleEnv;
  #retentionTimer: TimerHandle | undefined;
  #recovered = false;

  constructor(deps: RunServiceDeps) {
    this.#db = deps.database.db;
    this.#helper = deps.helper;
    this.#disks = deps.disks;
    this.#audit = deps.audit;
    this.#clock = deps.clock;
    this.#newId = deps.newId ?? randomUUID;
    this.#timers = deps.timers ?? systemTimers;
    this.#logger = deps.logger ?? silentLogger;
    this.#events = new RunEvents(this.#logger);
    this.#store = new RunStore(this.#db, this.#clock, this.#events, (row) => plannedSteps(this.#hooks.size > 0, row.dryRun));
    this.#env = {
      db: this.#db,
      clock: this.#clock,
      timers: this.#timers,
      store: this.#store,
      logger: this.#logger,
      helper: this.#helper,
      disks: this.#disks,
      audit: this.#audit,
      newId: this.#newId,
      hooks: this.#hooks,
      nextRun: deps.nextRun ?? (() => null),
      closing: this.#closing.signal,
      failQueued: (diskId, error) => {
        this.#failQueued(diskId, error);
      },
    };
    deps.notices.register("sync-runs", () => countUnseenNotices(this.#db));
    this.ready = this.#start();
  }

  async start(jobId: string, options: StartRunOptions): Promise<{ readonly run: RunSummary; readonly skipped: boolean }> {
    await this.ready;
    const job = this.#requireJob(jobId);
    const active = findActiveRunForJob(this.#db, jobId);
    if (active !== undefined) {
      if (options.trigger === "manual") {
        throw new SyncError("already-active", "The job is already queued or running.", { runId: active.id });
      }
      return { run: toRunSummary(this.#insertSkipped(job, "already-running", options.scheduledFor ?? null)), skipped: true };
    }

    const runId = this.#newId();
    const diskId = job.job.diskId;
    const keepAwake = options.keepAwake ?? false;
    const leaseId = this.#disks.leases.acquireRun(diskId, { runId, keepAwake });
    // Tracked before the row is published, so a listener can already cancel it.
    this.#active.set(runId, new ActiveRun(runId, diskId, leaseId));
    let row: SyncRunRow;
    try {
      const at = this.#now();
      row = this.#store.insertQueued({
        id: runId,
        jobId,
        jobName: job.job.name,
        diskId,
        diskLabel: job.diskLabel,
        trigger: options.trigger,
        dryRun: options.dryRun ?? false,
        keepAwake,
        scheduledFor: options.scheduledFor ?? null,
        status: "queued",
        step: "queued",
        steps: [{ step: "queued", startedAt: at, endedAt: null, outcome: null }],
        queuedAt: at,
      });
    } catch (error) {
      this.#active.delete(runId);
      this.#disks.leases.release(leaseId);
      throw error;
    }
    this.#worker(diskId).wake();
    return { run: toRunSummary(row), skipped: false };
  }

  recordSkipped(jobId: string, options: { readonly reason: RunSkipReason; readonly scheduledFor: string }): RunSummary {
    return toRunSummary(this.#insertSkipped(this.#requireJob(jobId), options.reason, options.scheduledFor));
  }

  async cancel(runId: string): Promise<void> {
    // Once ready, the checks run in the caller's turn, before the run can move on.
    if (!this.#recovered) await this.ready;
    const row = getSyncRun(this.#db, runId);
    if (row === undefined) throw new SyncError("not-found", "There is no such run.");
    const run = this.#active.get(runId);
    if ((row.status !== "queued" && row.status !== "running") || run === undefined) {
      throw new SyncError("not-cancellable", "The run already ended.");
    }
    switch (run.phase) {
      case "finishing":
        throw new SyncError("finishing", "The run is finishing and can no longer be cancelled.");
      case "queued":
        this.#endQueued(run, { status: "cancelled", stepOutcome: "cancelled" });
        return;
      case "copying":
        run.requestCancel();
        // Asked again on a second Cancel, in case the helper could not be reached the first time.
        if (run.handle !== null) await cancelCopy(this.#helper, run.handle);
        return;
      default:
        run.requestCancel();
    }
  }

  get(runId: string): RunDetail | null {
    const row = getSyncRun(this.#db, runId);
    return row === undefined ? null : this.#store.detail(row);
  }

  list(query: ListRunsQuery): RunPage {
    const page = listRunsPage(this.#db, {
      filter: query.filter,
      ...(query.jobId === undefined ? {} : { jobId: query.jobId }),
      ...(query.diskId === undefined ? {} : { diskId: query.diskId }),
      page: query.page,
      pageSize: RUNS_PAGE_SIZE,
    });
    return {
      runs: page.rows.map(toRunSummary),
      page: query.page,
      pageCount: Math.max(1, Math.ceil(page.total / RUNS_PAGE_SIZE)),
      counts: page.counts,
    };
  }

  log(runId: string, query: RunLogQuery): RunLogPage {
    const row = getSyncRun(this.#db, runId);
    if (row === undefined) throw new SyncError("not-found", "There is no such run.");
    const { lines, hasOlder } = listRunLog(this.#db, runId, {
      ...(query.after === undefined ? {} : { after: query.after }),
      ...(query.before === undefined ? {} : { before: query.before }),
      limit: query.limit,
      errorsOnly: query.errorsOnly,
    });
    return {
      lines: lines.map(({ seq, at, kind, text }) => ({ seq, at, kind, text })),
      hasOlder,
      logSeq: row.logSeq,
      logTrimmed: row.logTrimmed,
      logRemovedAt: row.logRemovedAt,
    };
  }

  queue(diskId: string): DiskQueue {
    const running = getRunningRun(this.#db, diskId);
    return {
      running: running === undefined ? null : toRunSummary(running),
      queued: listQueuedRuns(this.#db, diskId).map(toRunSummary),
    };
  }

  lastForJob(jobId: string): RunSummary | null {
    const row = lastEndedRunForJob(this.#db, jobId);
    return row === undefined ? null : toRunSummary(row);
  }

  lastForDisk(diskId: string): RunSummary | null {
    const row = lastEndedRunForDisk(this.#db, diskId);
    return row === undefined ? null : toRunSummary(row);
  }

  markSeen(selection: MarkRunsSeenBody): void {
    const unseen = this.#unseenEndedRuns("runIds" in selection ? selection.runIds : undefined);
    if (unseen.length === 0) return;
    markRunsSeen(this.#db, selection, this.#now());
    for (const runId of unseen) {
      const row = getSyncRun(this.#db, runId);
      if (row !== undefined) this.#events.change(toRunSummary(row));
    }
  }

  onRunChange(listener: (run: RunSummary) => void): () => void {
    return this.#events.onChange(listener);
  }

  onRunEnded(listener: (event: RunEnded) => void): () => void {
    return this.#events.onEnded(listener);
  }

  onRunActivity(runId: string, listener: (activity: RunActivity) => void): () => void {
    return this.#events.onActivity(runId, listener);
  }

  registerAfterRun(name: string, hook: AfterRunHook): void {
    if (this.#hooks.has(name)) throw new Error(`An after-run hook named ${name} is registered already.`);
    this.#hooks.set(name, hook);
  }

  async close(): Promise<void> {
    this.#closing.abort();
    if (this.#retentionTimer !== undefined) this.#timers.clearInterval(this.#retentionTimer);
    this.#retentionTimer = undefined;
    for (const run of this.#active.values()) run.shutDown();
    await this.ready.catch(() => undefined);
    await Promise.all([...this.#workers.values()].map((worker) => worker.idle));
    // Runs no worker took (still queued, or a copy not attached again) keep their rows for the next start, not their leases.
    for (const run of this.#active.values()) this.#disks.leases.release(run.leaseId);
    this.#active.clear();
  }

  async #start(): Promise<void> {
    await this.#disks.ready;
    if (this.#closing.signal.aborted) return;
    this.#sweepLogs();
    this.#retentionTimer = this.#timers.setInterval(() => {
      this.#sweepLogs();
    }, RETENTION_SWEEP_INTERVAL_MS);

    const plan = await planRecovery(this.#db, this.#helper, this.#logger);
    for (const row of plan.interrupted) await this.#interrupt(row);
    for (const row of plan.attach) {
      const resumes = this.#resumes.get(row.diskId) ?? [];
      resumes.push({ run: this.#track(row, "copying"), row, handle: row.helperHandle });
      this.#resumes.set(row.diskId, resumes);
    }
    for (const row of plan.queued) this.#track(row, "queued");
    for (const diskId of new Set([...plan.attach, ...plan.queued].map((row) => row.diskId))) this.#worker(diskId).wake();
    this.#recovered = true;
  }

  /** Takes the run's lease again after a restart: leases live in memory only (devices 0004). */
  #track(row: SyncRunRow, phase: RunPhase): ActiveRun {
    const leaseId = this.#disks.leases.acquireRun(row.diskId, { runId: row.id, keepAwake: row.keepAwake });
    const run = new ActiveRun(row.id, row.diskId, leaseId, phase);
    this.#active.set(row.id, run);
    return run;
  }

  /** A running row with no copy to attach to: the copy (if any) stopped while no server watched it. */
  async #interrupt(row: SyncRunRow): Promise<void> {
    const copied = row.copySeqBase !== null;
    const ended = this.#store.end(row.id, {
      status: "failed",
      stepOutcome: "failed",
      error: INTERRUPTED,
      ...(copied ? { filesCopied: row.progressFiles, bytesCopied: row.progressBytes, filesDeleted: row.progressDeleted } : {}),
    });
    auditMirrorDeletions(this.#audit, ended, copied ? storedDeletedPaths(this.#db, row.id, row.copySeqBase ?? 0) : []);
    if (row.mountId !== null) await unmountShare(this.#helper, row.mountId);
  }

  #worker(diskId: string): DiskWorker {
    let worker = this.#workers.get(diskId);
    if (worker === undefined) {
      worker = new DiskWorker(() => this.#nextWork(diskId), this.#logger);
      this.#workers.set(diskId, worker);
    }
    return worker;
  }

  #nextWork(diskId: string): (() => Promise<void>) | undefined {
    if (this.#closing.signal.aborted) return undefined;
    const resume = this.#resumes.get(diskId)?.shift();
    if (resume !== undefined) return () => this.#settle(resume.run, resumeCopy(this.#env, resume.run, resume.row, resume.handle));
    const row = listQueuedRuns(this.#db, diskId)[0];
    if (row === undefined) return undefined;
    const run = this.#active.get(row.id) ?? this.#track(row, "queued");
    return () => this.#settle(run, runFromQueue(this.#env, run));
  }

  async #settle(run: ActiveRun, work: Promise<void>): Promise<void> {
    try {
      await work;
    } finally {
      this.#active.delete(run.id);
    }
  }

  /** After a wake failed, the disk's waiting runs fail with the same reason (sync 0003). */
  #failQueued(diskId: string, error: RunError): void {
    for (const row of listQueuedRuns(this.#db, diskId)) {
      const run = this.#active.get(row.id);
      if (run?.phase === "queued") this.#endQueued(run, { status: "failed", stepOutcome: "failed", error });
    }
  }

  #endQueued(run: ActiveRun, ending: RunEnding): void {
    this.#store.end(run.id, ending);
    this.#active.delete(run.id);
    this.#disks.leases.release(run.leaseId);
  }

  #insertSkipped(job: SyncJobWithShare, reason: RunSkipReason, scheduledFor: string | null): SyncRunRow {
    const at = this.#now();
    return this.#store.insertEnded({
      id: this.#newId(),
      jobId: job.job.id,
      jobName: job.job.name,
      diskId: job.job.diskId,
      diskLabel: job.diskLabel,
      trigger: "schedule",
      scheduledFor,
      status: "skipped",
      step: null,
      queuedAt: at,
      endedAt: at,
      errorCode: reason,
    });
  }

  #requireJob(jobId: string): SyncJobWithShare {
    const job = getSyncJob(this.#db, jobId);
    if (job === undefined) throw new SyncError("not-found", "There is no such job.");
    return job;
  }

  /** The ended runs not yet seen, of the given ids or of all. */
  #unseenEndedRuns(runIds: readonly string[] | undefined): string[] {
    const ended: readonly string[] = ENDED_STATUSES;
    return this.#db
      .select({ id: syncRuns.id, status: syncRuns.status, seenAt: syncRuns.seenAt })
      .from(syncRuns)
      .where(runIds === undefined ? inArray(syncRuns.status, [...ENDED_STATUSES]) : inArray(syncRuns.id, [...runIds]))
      .all()
      .filter((row) => row.seenAt === null && ended.includes(row.status))
      .map((row) => row.id);
  }

  #sweepLogs(): void {
    const now = this.#clock();
    const cutoff = new Date(now.getTime() - RUN_LOG_RETENTION_DAYS * DAY_MS).toISOString();
    try {
      removeLogsOfRunsEndedBefore(this.#db, cutoff, now.toISOString());
    } catch (error) {
      this.#logger.error({ err: error }, "Old run logs could not be removed");
    }
  }

  #now(): string {
    return this.#clock().toISOString();
  }
}
