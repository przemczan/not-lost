import {
  scheduleSchema,
  UPCOMING_RUNS_DEFAULT_LIMIT,
  type Schedule,
  type ScheduledRun,
  type TimelineRun,
  type UpcomingRun,
} from "@notlost/contracts";
import {
  lastFinishedRunTimes,
  lastScheduledFor,
  listRunsInWindow,
  listScheduledJobs,
  type Database,
  type PoolScope,
  type ScheduledJob,
  type SyncRunRow,
} from "@notlost/core";
import type { Clock } from "../../../clock.ts";
import { CATCH_UP_LIMIT_MS } from "../runs/limits.ts";
import { poolDiskIdsIn, type PoolDiskIds } from "../pool-disks.ts";
import { latestOccurrence, nextOccurrence } from "./occurrences.ts";

/** A scheduled time not yet handled: run it, or record it as missed when it is too late. */
export interface DueTime {
  readonly jobId: string;
  readonly jobName: string;
  readonly poolId: string;
  readonly scheduledFor: Date;
  /** `CATCH_UP_LIMIT_MS` or more after `scheduledFor`: recorded as skipped `missed`. */
  readonly tooLate: boolean;
}

export interface ScheduleTimelineWindow extends PoolScope {
  /** Inclusive. */
  readonly from: Date;
  /** Exclusive. */
  readonly to: Date;
}

/** `services.schedules`: reads only, so it is built without HTTP or the scheduler loop (the management command's `status`). */
export interface ScheduleService {
  /** The host's IANA time zone, which schedules use. */
  readonly timeZone: string;
  /** ISO UTC; null when the job is disabled, has no schedule or doesn't exist. */
  nextRun(jobId: string): string | null;
  /** The soonest next run of the jobs of one Pool, or of every Pool on one Disk. */
  nextIn(scope: PoolScope): { readonly jobId: string; readonly at: string } | null;
  /** Each enabled job's next run, soonest first, then by name; of one Pool, or of every Pool on one Disk. */
  upcoming(query?: PoolScope & { readonly limit?: number }): UpcomingRun[];
  /** The latest scheduled time of each enabled job not yet handled, soonest first, then by name. */
  due(now: Date): DueTime[];
  /** The soonest next scheduled time of any enabled job, or null with none. */
  nextDueAfter(now: Date): Date | null;
  /** Every occurrence of each enabled job inside the window, soonest first, then by name; and the runs overlapping it. */
  timeline(window: ScheduleTimelineWindow): { scheduled: ScheduledRun[]; runs: TimelineRun[] };
}

export interface ScheduleServiceDeps {
  readonly database: Database;
  readonly clock: Clock;
  readonly timeZone: string;
}

/**
 * A stored schedule, validated on read: a row a newer or older version wrote in a shape this one doesn't know counts
 * as None rather than breaking every job list.
 */
export function readSchedule(stored: unknown): Schedule | null {
  const parsed = scheduleSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

const laterOf = (a: string | null | undefined, b: string | null | undefined): number | undefined => {
  const times = [a, b].filter((time) => typeof time === "string").map((time) => Date.parse(time));
  return times.length === 0 ? undefined : Math.max(...times);
};

function toTimelineRun(row: SyncRunRow, diskIds: PoolDiskIds): TimelineRun {
  return {
    id: row.id,
    jobId: row.jobId,
    jobName: row.jobName,
    poolId: row.poolId,
    diskIds: diskIds(row.poolId),
    status: row.status,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
    warning: row.warningCode === null ? null : { code: row.warningCode, message: row.warningMessage ?? "" },
  };
}

/** The scope's own fields only, without any other a query holds. */
function scopeOf(scope: PoolScope): PoolScope {
  return {
    ...(scope.poolId === undefined ? {} : { poolId: scope.poolId }),
    ...(scope.diskId === undefined ? {} : { diskId: scope.diskId }),
  };
}

/** Each time the schedule falls due in `[from, to)`. */
function occurrencesIn(schedule: Schedule, from: Date, to: Date, timeZone: string): Date[] {
  const found: Date[] = [];
  // nextOccurrence is strictly after its argument, so start a millisecond early to include `from` itself.
  let cursor = new Date(from.getTime() - 1);
  for (;;) {
    const at = nextOccurrence(schedule, cursor, timeZone);
    if (at === null || at.getTime() >= to.getTime() || at.getTime() <= cursor.getTime()) return found;
    found.push(at);
    cursor = at;
  }
}

export function createScheduleService(deps: ScheduleServiceDeps): ScheduleService {
  const { database, clock, timeZone } = deps;
  const db = database.db;
  const diskIds = poolDiskIdsIn(db);

  const withSchedules = (filter: PoolScope & { readonly jobId?: string } = {}) =>
    listScheduledJobs(db, filter).flatMap((job) => {
      const schedule = readSchedule(job.schedule);
      return schedule === null ? [] : [{ job, schedule }];
    });

  const nextRuns = (jobs: readonly { job: ScheduledJob; schedule: Schedule }[], now: Date): UpcomingRun[] =>
    jobs
      .flatMap(({ job, schedule }) => {
        const at = nextOccurrence(schedule, now, timeZone);
        return at === null
          ? []
          : [{ jobId: job.id, jobName: job.name, poolId: job.poolId, diskIds: diskIds(job.poolId), at: at.toISOString() }];
      })
      // Jobs come sorted by name and the sort is stable, so ties stay by name.
      .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));

  return {
    timeZone,

    nextRun(jobId) {
      return nextRuns(withSchedules({ jobId }), clock())[0]?.at ?? null;
    },

    nextIn(scope) {
      if (scope.poolId === undefined && scope.diskId === undefined) return null;
      const next = nextRuns(withSchedules(scopeOf(scope)), clock())[0];
      return next === undefined ? null : { jobId: next.jobId, at: next.at };
    },

    upcoming(query = {}) {
      const jobs = withSchedules(scopeOf(query));
      return nextRuns(jobs, clock()).slice(0, query.limit ?? UPCOMING_RUNS_DEFAULT_LIMIT);
    },

    due(now) {
      return withSchedules()
        .flatMap(({ job, schedule }): DueTime[] => {
          const latest = latestOccurrence(schedule, now, timeZone);
          if (latest === null) return [];
          // Times at or before the baseline were handled already, or came before the schedule was set or enabled.
          const handledUntil = laterOf(job.scheduleSetAt, lastScheduledFor(db, job.id));
          if (handledUntil !== undefined && latest.getTime() <= handledUntil) return [];
          return [
            {
              jobId: job.id,
              jobName: job.name,
              poolId: job.poolId,
              scheduledFor: latest,
              tooLate: now.getTime() - latest.getTime() >= CATCH_UP_LIMIT_MS,
            },
          ];
        })
        .toSorted((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
    },

    nextDueAfter(now) {
      const next = nextRuns(withSchedules(), now)[0];
      return next === undefined ? null : new Date(next.at);
    },

    timeline({ from, to, ...scope }) {
      const jobs = withSchedules(scopeOf(scope));
      const lastRuns = lastFinishedRunTimes(
        db,
        jobs.map(({ job }) => job.id),
      );
      const durations = new Map(lastRuns.map((run) => [run.jobId, Math.max(0, Date.parse(run.endedAt) - Date.parse(run.startedAt))]));
      const scheduled = jobs
        .flatMap(({ job, schedule }) =>
          occurrencesIn(schedule, from, to, timeZone).map((at) => ({
            jobId: job.id,
            jobName: job.name,
            poolId: job.poolId,
            diskIds: diskIds(job.poolId),
            at: at.toISOString(),
            expectedDurationMs: durations.get(job.id) ?? null,
          })),
        )
        // Jobs come sorted by name and the sort is stable, so ties stay by name.
        .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const runs = listRunsInWindow(db, {
        from: from.toISOString(),
        to: to.toISOString(),
        now: clock().toISOString(),
        ...scopeOf(scope),
      }).map((row) => toTimelineRun(row, diskIds));
      return { scheduled, runs };
    },
  };
}
