import type { RsyncRunResult, RunError, RunStep, RunStepOutcome, RunWarning } from "@notlost/contracts";
import type { StoredRunSettings, SyncRunChange, SyncRunRow } from "@notlost/core";
import { getPool, getSyncJob, lastEndedRunForJob } from "@notlost/core";
import { HelperError, HelperUnavailable, type HelperClient, type RsyncRunHandle } from "../../../helper/index.ts";
import type { AuditLog } from "../../audit/audit-log.ts";
import type { AfterRunContext, AfterRunHook, AfterRunPool } from "../types.ts";
import { poolDiskIdsIn } from "../pool-disks.ts";
import { toJobDetail } from "../views.ts";
import type { ActiveRun } from "./active-run.ts";
import { runAfterRunHooks } from "./after-run.ts";
import { CopyLog, freshCopy, resumedCopy, type CopyLogEnv } from "./copy-log.ts";
import type { RunDisks } from "./env.ts";
import { INTERRUPTED, interpretRsyncResult, interpretStartError, type CopyOutcome } from "./exit-codes.ts";
import { cancelCopy, messageOf, unmountShare } from "./helper-calls.ts";
import { REATTACH_BACKOFF_MAX_MS, REATTACH_BACKOFF_START_MS, REATTACH_WINDOW_MS } from "./limits.ts";
import { auditMirrorDeletions } from "./mirror-audit.ts";
import { STEP_TEXT, withStep } from "./steps.ts";

export interface LifecycleEnv extends CopyLogEnv {
  readonly helper: HelperClient;
  readonly disks: RunDisks;
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly hooks: ReadonlyMap<string, AfterRunHook>;
  /** The job's next scheduled run, ISO UTC, for the job a hook sees. */
  readonly nextRun: (jobId: string) => string | null;
  /** Aborted by `close()`: a run stops where it is and leaves its row for the next start. */
  readonly closing: AbortSignal;
  /** Fails the runs still waiting in the Pool's queue, after its wake failed. */
  readonly failQueued: (poolId: string, error: RunError) => void;
}

/** The server shuts down: the run's row stays as it is. */
type Ending = CopyOutcome | { readonly status: "closed" };

const CLOSED: Ending = { status: "closed" };
const CANCELLED: CopyOutcome = { status: "cancelled" };
const failed = (error: RunError): CopyOutcome => ({ status: "failed", error });

const LOCKED: RunError = {
  code: "locked",
  message: "An encrypted dataset on the disk is locked. NotLost cannot unlock it yet, so the run cannot copy to it.",
};
const HELPER_UNAVAILABLE: RunError = { code: "helper-unavailable", message: "The helper cannot be reached." };

/** A broken stream to the helper, as opposed to an answer from it. */
const isDropped = (error: unknown): boolean =>
  error instanceof HelperUnavailable || (error instanceof HelperError && error.code === "Internal");

/** Takes a queued run through waking, mounting, copying, unmounting, the after-run hooks and finishing. */
export function runFromQueue(env: LifecycleEnv, run: ActiveRun): Promise<void> {
  return new Lifecycle(env, run).fromQueue();
}

/** Carries on with a copy that was going on when the server stopped; the row has its handle. */
export function resumeCopy(env: LifecycleEnv, run: ActiveRun, row: SyncRunRow, handle: string): Promise<void> {
  return new Lifecycle(env, run).resume(row, handle);
}

class Lifecycle {
  readonly #env: LifecycleEnv;
  readonly #run: ActiveRun;
  /** The outcome the open step gets when the next one starts. */
  #stepOutcome: RunStepOutcome = "done";
  #mountId: string | null = null;
  #pool: AfterRunPool | null = null;
  #copy: CopyLog | null = null;
  #result: RsyncRunResult | null = null;
  #warning: RunWarning | null = null;
  #snapshot: { readonly dataset: string; readonly name: string } | null = null;

  constructor(env: LifecycleEnv, run: ActiveRun) {
    this.#env = env;
    this.#run = run;
  }

  async fromQueue(): Promise<void> {
    await this.#complete(await this.#guard(() => this.#prepareAndCopy()));
  }

  async resume(row: SyncRunRow, handle: string): Promise<void> {
    this.#mountId = row.mountId;
    // The Pool was imported when the copy started; its name now is the one it was imported under.
    const pool = getPool(this.#env.db, this.#run.poolId);
    if (pool !== undefined) this.#pool = { poolId: pool.id, poolName: pool.name, poolGuid: pool.guid };
    this.#run.phase = "copying";
    this.#run.handle = handle;
    const copy = new CopyLog(this.#env, this.#run.id, resumedCopy(this.#env.db, row));
    this.#copy = copy;
    await this.#complete(await this.#guard(() => this.#follow(handle, copy)));
  }

  /** A run never stays queued or running because of a mistake here: it fails with the message instead. */
  async #guard(work: () => Promise<Ending>): Promise<Ending> {
    try {
      return await work();
    } catch (error) {
      this.#env.logger.error({ err: error, runId: this.#run.id }, "A run failed unexpectedly");
      return failed({ code: "failed", message: messageOf(error) });
    }
  }

  async #prepareAndCopy(): Promise<Ending> {
    const env = this.#env;
    const run = this.#run;

    run.phase = "waking";
    this.#enter("waking");
    let pool;
    try {
      pool = await env.disks.ensurePoolAwake(run.poolId, { signal: run.stopSignal });
    } catch (error) {
      const stopped = this.#stopped();
      if (stopped !== null) return stopped;
      const wakeFailed: RunError = { code: "wake-failed", message: messageOf(error) };
      env.failQueued(run.poolId, wakeFailed);
      return failed(wakeFailed);
    }
    const afterWake = this.#stopped();
    if (afterWake !== null) return afterWake;
    if (pool.locked) return failed(LOCKED);
    this.#pool = { poolId: pool.poolId, poolName: pool.poolName, poolGuid: pool.poolGuid };

    // The run leaves the queue: from here on, an edit of the job applies to its next run only.
    const row = env.store.row(run.id);
    const job = row.jobId === null ? undefined : getSyncJob(env.db, row.jobId);
    if (job === undefined) return failed({ code: "failed", message: "The job was deleted before the run could start." });
    // The run's Pool was fixed when it was queued; the job's destination was checked for overlaps on its new Pool only.
    if (job.job.poolId !== run.poolId)
      return failed({ code: "failed", message: "The job was moved to another disk before the run could start." });
    const settings: StoredRunSettings = {
      address: job.share.address,
      sourceSubpath: job.job.sourceSubpath,
      destinationPath: job.job.destinationPath,
      mirror: job.job.mirror,
      automaticSnapshots: job.job.automaticSnapshots,
      excludes: [...job.job.excludes],
    };

    run.phase = "mounting";
    const mountId = env.newId();
    // The mount id is stored first, so a restart can still unmount it.
    this.#enter("mounting", { status: "running", startedAt: this.#now(), settings, mountId });
    try {
      await env.helper.call("smb.mount", { shareId: job.share.id, mountId });
    } catch (error) {
      // A Cancel or a shutdown while it mounted wins over the mount's own failure.
      const stopped = this.#stopped();
      if (stopped !== null) return stopped;
      return failed(error instanceof HelperUnavailable ? HELPER_UNAVAILABLE : { code: "share-mount-failed", message: messageOf(error) });
    }
    this.#mountId = mountId;
    const afterMount = this.#stopped();
    if (afterMount !== null) return afterMount;

    run.phase = "copying";
    this.#enter("copying", {
      progressBytes: 0,
      progressPercent: 0,
      progressRate: 0,
      progressFiles: 0,
      progressDeleted: 0,
      currentFile: null,
    });
    let attachment: RsyncRunHandle;
    try {
      attachment = await env.helper.startRsync({
        mountId,
        sourceSubpath: settings.sourceSubpath,
        pool: pool.poolName,
        destinationPath: settings.destinationPath,
        mirror: settings.mirror,
        excludes: settings.excludes,
        dryRun: row.dryRun,
      });
    } catch (error) {
      return interpretStartError(error);
    }
    const copySeqBase = env.store.row(run.id).logSeq;
    env.store.write(run.id, [], { helperHandle: attachment.handle, copySeqBase, helperSeq: 0 });
    run.handle = attachment.handle;
    const copy = new CopyLog(env, run.id, freshCopy(copySeqBase));
    this.#copy = copy;
    // A Cancel that came while rsync was starting had no handle to cancel yet.
    if (run.cancelRequested) this.#cancelQuietly(attachment.handle);
    return this.#follow(attachment.handle, copy, attachment);
  }

  /** Reads the run's events to its result, attaching again after a dropped stream. */
  async #follow(handle: string, copy: CopyLog, first?: RsyncRunHandle): Promise<Ending> {
    const run = this.#run;
    let attachment = first;
    let droppedAt: number | null = null;
    let seqAtDrop = 0;
    let pause = REATTACH_BACKOFF_START_MS;
    for (;;) {
      if (this.#env.closing.aborted) {
        attachment?.detach();
        return CLOSED;
      }
      try {
        attachment ??= await this.#env.helper.attachRsync({ handle, afterSeq: copy.helperSeq });
        this.#result = await this.#consume(attachment, copy);
        return interpretRsyncResult(this.#result, run.cancelRequested);
      } catch (error) {
        // The stream may still be open, such as when storing a batch threw.
        attachment?.detach();
        attachment = undefined;
        if (this.#env.closing.aborted) return CLOSED;
        if (error instanceof HelperError && error.code === "NotFound") return failed(INTERRUPTED);
        if (error instanceof HelperError && error.code === "Cancelled") return run.cancelRequested ? CANCELLED : failed(INTERRUPTED);
        if (!isDropped(error)) {
          // The run ends here and its share is unmounted next, so the copy must not go on behind it.
          await cancelCopy(this.#env.helper, handle).catch((cancelError: unknown) => {
            this.#env.logger.warn({ err: cancelError, runId: run.id }, "Cancelling a copy failed");
          });
          return failed({ code: "rsync-failed", message: messageOf(error) });
        }
        const now = this.#env.clock().getTime();
        // A stream that delivered events since the last drop starts a new window.
        if (droppedAt === null || copy.helperSeq > seqAtDrop) {
          droppedAt = now;
          seqAtDrop = copy.helperSeq;
          pause = REATTACH_BACKOFF_START_MS;
        }
        if (now - droppedAt + pause > REATTACH_WINDOW_MS) return failed(INTERRUPTED);
        await this.#pause(pause);
        pause = Math.min(pause * 2, REATTACH_BACKOFF_MAX_MS);
      }
    }
  }

  async #consume(attachment: RsyncRunHandle, copy: CopyLog): Promise<RsyncRunResult> {
    const detach = (): void => {
      attachment.detach();
    };
    // A shutdown that came while attaching fires no event any more: without this the copy would be read to its end.
    if (this.#env.closing.aborted) detach();
    else this.#env.closing.addEventListener("abort", detach, { once: true });
    try {
      for await (const event of attachment.events) copy.push(event);
      return await attachment.result;
    } finally {
      this.#env.closing.removeEventListener("abort", detach);
    }
  }

  async #complete(ending: Ending): Promise<void> {
    const run = this.#run;
    try {
      this.#copy?.close();
      if (ending.status === "closed") {
        // A copy belongs to the helper and goes on; the next start attaches to it and unmounts after it.
        if (run.phase !== "copying" && this.#mountId !== null) await unmountShare(this.#env.helper, this.#mountId);
        return;
      }
      if (ending.status !== "succeeded") this.#stepOutcome = ending.status === "failed" ? "failed" : "cancelled";
      else if (ending.warning !== null) this.#warn(ending.warning);

      run.phase = "unmounting";
      await this.#unmount();
      const row = this.#env.store.row(run.id);
      if (ending.status === "succeeded" && !row.dryRun && this.#env.hooks.size > 0) await this.#afterRun(row);
      this.#finish(ending);
    } finally {
      this.#env.disks.leases.release(run.leaseId);
    }
  }

  async #unmount(): Promise<void> {
    if (this.#mountId === null) return;
    const failure = await unmountShare(this.#env.helper, this.#mountId);
    if (failure !== null) this.#warn({ code: "unmount-failed", message: `The share could not be unmounted: ${failure}` });
  }

  async #afterRun(row: SyncRunRow): Promise<void> {
    const run = this.#run;
    run.phase = "hooks";
    if (this.#pool === null) {
      this.#warn({ code: "after-run-skipped", message: "The run's pool is not known, so the after-run steps did not run." });
      return;
    }
    const job = row.jobId === null ? undefined : getSyncJob(this.#env.db, row.jobId);
    const context: AfterRunContext = {
      run: this.#env.store.detail(row),
      job:
        job === undefined
          ? null
          : toJobDetail(
              job,
              { activeRun: row, lastRun: lastEndedRunForJob(this.#env.db, job.job.id) },
              this.#env.nextRun(job.job.id),
              poolDiskIdsIn(this.#env.db),
            ),
      pool: this.#pool,
      signal: run.afterRunSignal,
      step: (name) => {
        this.#enter(name);
      },
      log: (kind, text) => {
        this.#env.store.write(run.id, [{ kind, text }]);
      },
    };
    await runAfterRunHooks(this.#env.hooks, context, {
      warning: (warning) => {
        this.#warn(warning);
      },
      snapshot: (dataset, name) => {
        this.#snapshot = { dataset, name };
      },
    });
  }

  #finish(ending: CopyOutcome): void {
    this.#run.phase = "finishing";
    this.#enter("finishing");
    const copy = this.#copy;
    // A stopped rsync printed no stats, whatever the result holds.
    const stats = this.#result !== null && !this.#result.cancelled ? this.#result.stats : null;
    const ended = this.#env.store.end(this.#run.id, {
      status: ending.status,
      stepOutcome: "done",
      ...(ending.status === "failed" ? { error: ending.error } : {}),
      warning: this.#warning,
      exitCode: this.#result?.exitCode ?? null,
      // A copy cut short has no stats: what its lines counted is the best there is.
      filesCopied: stats?.filesTransferred ?? copy?.files ?? null,
      bytesCopied: stats?.bytesTransferred ?? copy?.bytes ?? null,
      filesDeleted: stats?.filesDeleted ?? copy?.deleted ?? null,
      snapshotName: this.#snapshot?.name ?? null,
      snapshotDataset: this.#snapshot?.dataset ?? null,
    });
    auditMirrorDeletions(this.#env.db, this.#env.audit, ended, copy?.deletedPaths ?? []);
  }

  /** The first warning is the run's; every one is a line in the log. */
  #warn(warning: RunWarning): void {
    this.#warning ??= warning;
    if (this.#stepOutcome === "done") this.#stepOutcome = "warning";
    this.#env.store.write(this.#run.id, [{ kind: "warning", text: warning.message }]);
  }

  #enter(step: RunStep, patch: SyncRunChange = {}): void {
    const row = this.#env.store.row(this.#run.id);
    const text = step === "copying" && row.dryRun ? "Comparing as a dry run: nothing changes on the disk." : STEP_TEXT[step];
    this.#env.store.write(this.#run.id, [{ kind: "info", text }], {
      ...patch,
      step,
      steps: withStep(row.steps, step, this.#now(), this.#stepOutcome),
    });
    this.#stepOutcome = "done";
  }

  /** A step boundary: the server shuts down, or Cancel was asked for. */
  #stopped(): Ending | null {
    if (this.#env.closing.aborted) return CLOSED;
    if (this.#run.cancelRequested) return CANCELLED;
    return null;
  }

  #cancelQuietly(handle: string): void {
    cancelCopy(this.#env.helper, handle).catch((error: unknown) => {
      this.#env.logger.warn({ err: error, runId: this.#run.id }, "Cancelling a copy failed");
    });
  }

  #pause(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.#env.closing.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        this.#env.timers.clearTimeout(timer);
        this.#env.closing.removeEventListener("abort", done);
        resolve();
      };
      const timer = this.#env.timers.setTimeout(done, milliseconds);
      this.#env.closing.addEventListener("abort", done, { once: true });
    });
  }

  #now(): string {
    return this.#env.clock().toISOString();
  }
}
