import type { Clock } from "../../../clock.ts";
import { systemTimers, type RunLogger, type TimerHandle, type Timers } from "../runs/env.ts";
import { SCHEDULER_MAX_SLEEP_MS } from "../runs/limits.ts";
import type { JobService, SyncService } from "../types.ts";
import type { DueTime, ScheduleService } from "./service.ts";

export interface SchedulerDeps {
  readonly sync: Pick<SyncService, "ready" | "runs">;
  readonly jobs: Pick<JobService, "onChange">;
  readonly schedules: Pick<ScheduleService, "due" | "nextDueAfter">;
  readonly clock: Clock;
  readonly timers?: Timers;
  readonly log: RunLogger;
}

export interface Scheduler {
  /**
   * Handles every scheduled time due at `now` and not handled yet: a run under the catch-up limit late starts, an
   * older one is recorded as skipped `missed`. Startup catch-up and normal firing are the same call.
   */
  tick(now?: Date): Promise<void>;
  /** Ticks now and sets the timer again: after a job was created, edited or deleted. */
  poke(): void;
  /** Stops the timer and waits for a tick in progress. */
  stop(): Promise<void>;
}

/** A conflict on `sync_runs_job_scheduled_for_index`: the time was handled already. */
function isAlreadyHandled(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "SQLITE_CONSTRAINT_UNIQUE";
}

/**
 * The in-process scheduler (platform 0012, sync 0002). Started by `buildServer` only; it waits for `sync.ready`, so
 * runs reattached at start already count as active. Its timer is set for the soonest next scheduled time, but never
 * more than a minute ahead, so a wall-clock jump is caught within a minute.
 */
export function startScheduler(deps: SchedulerDeps): Scheduler {
  const timers = deps.timers ?? systemTimers;
  let timer: TimerHandle | undefined;
  let started = false;
  let stopped = false;
  // Ticks never overlap: each waits for the one before.
  let ticking: Promise<void> = Promise.resolve();

  async function handle(due: DueTime): Promise<void> {
    const scheduledFor = due.scheduledFor.toISOString();
    try {
      if (due.tooLate) {
        deps.sync.runs.recordSkipped(due.jobId, { reason: "missed", scheduledFor });
      } else {
        // A busy job comes back as a skipped `already-running` row for this time.
        await deps.sync.runs.start(due.jobId, { trigger: "schedule", scheduledFor, dryRun: false, keepAwake: false });
      }
    } catch (error) {
      if (isAlreadyHandled(error)) {
        deps.log.warn({ jobId: due.jobId, scheduledFor }, "The scheduled time was already handled.");
      } else {
        deps.log.error({ err: error, jobId: due.jobId, scheduledFor }, "The scheduled run could not be started.");
      }
    }
  }

  function tick(now?: Date): Promise<void> {
    ticking = ticking
      .catch(() => undefined)
      .then(async () => {
        if (stopped) return;
        // Several jobs due together all go into their disk queues in this one tick.
        for (const due of deps.schedules.due(now ?? deps.clock())) await handle(due);
      });
    return ticking;
  }

  function arm(): void {
    if (stopped) return;
    if (timer !== undefined) timers.clearTimeout(timer);
    const now = deps.clock();
    const next = deps.schedules.nextDueAfter(now);
    const delay = next === null ? SCHEDULER_MAX_SLEEP_MS : Math.min(Math.max(next.getTime() - now.getTime(), 0), SCHEDULER_MAX_SLEEP_MS);
    timer = timers.setTimeout(() => {
      timer = undefined;
      void wake();
    }, delay);
  }

  async function wake(): Promise<void> {
    try {
      await tick();
    } catch (error) {
      deps.log.error({ err: error }, "The scheduler could not check the schedules.");
    }
    arm();
  }

  const unsubscribe = deps.jobs.onChange(() => {
    scheduler.poke();
  });

  const scheduler: Scheduler = {
    tick,
    poke() {
      // Before the first tick there is nothing to redo: it reads the jobs as they are then.
      if (!started || stopped) return;
      void wake();
    },
    async stop() {
      stopped = true;
      unsubscribe();
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = undefined;
      await ticking.catch(() => undefined);
    },
  };

  void deps.sync.ready.then(
    () => {
      if (stopped) return;
      started = true;
      void wake();
    },
    (error: unknown) => {
      deps.log.error({ err: error }, "The scheduler did not start: the sync engine did not get ready.");
    },
  );
  return scheduler;
}
