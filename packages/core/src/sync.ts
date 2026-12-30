import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, max, ne, or, sql, type SQL } from "drizzle-orm";
import type { Db, Executor } from "./database.ts";
import { disks, poolMembers, pools, smbShares, syncJobs, syncRunLog, syncRuns, type SyncRunStatusValue } from "./schema.ts";

export type SmbShareRow = typeof smbShares.$inferSelect;
export type NewSmbShare = typeof smbShares.$inferInsert;
export type SyncJobRow = typeof syncJobs.$inferSelect;
export type NewSyncJob = typeof syncJobs.$inferInsert;
export type SyncRunRow = typeof syncRuns.$inferSelect;
export type NewSyncRun = typeof syncRuns.$inferInsert;
export type SyncRunLogRow = typeof syncRunLog.$inferSelect;
export type NewSyncRunLogLine = Omit<typeof syncRunLog.$inferInsert, "runId">;

/** The job columns an edit may change. */
export type SyncJobChange = Partial<
  Pick<
    NewSyncJob,
    | "name"
    | "sourceSubpath"
    | "poolId"
    | "destinationPath"
    | "mirror"
    | "automaticSnapshots"
    | "excludes"
    | "enabled"
    | "schedule"
    | "scheduleSetAt"
    | "updatedAt"
  >
>;
/** The share columns an edit may change; the password blob is already encrypted. */
export type SmbShareChange = Partial<Pick<NewSmbShare, "address" | "username" | "encryptedPassword" | "updatedAt">>;
export type SyncRunChange = Partial<Omit<SyncRunRow, "id">>;

export interface SyncJobWithShare {
  readonly job: SyncJobRow;
  readonly share: SmbShareRow;
  readonly poolName: string;
  /** The labels of the Pool's Disks, joined with ", " (sync 0008). */
  readonly diskLabel: string;
}

/**
 * Which Pools a list covers: one Pool, or every Pool with a member on one Disk (sync 0008). Neither lists them all;
 * both given, a Pool must match both.
 */
export interface PoolScope {
  readonly poolId?: string;
  readonly diskId?: string;
}

export interface JobDestination {
  readonly id: string;
  readonly name: string;
  readonly destinationPath: string;
}

export type SyncRunFilter = "all" | "active" | "failed" | "skipped" | "dry-run" | "notices";
export type SyncRunCounts = Record<SyncRunFilter, number>;

export interface SyncRunPage {
  readonly rows: SyncRunRow[];
  readonly total: number;
  readonly counts: SyncRunCounts;
}

export interface RunLogLimits {
  /** The most lines a run keeps. */
  readonly maxLines: number;
  /** The first lines by seq, never trimmed. */
  readonly headLines: number;
}

export interface RunLogQueryOptions {
  readonly after?: number;
  readonly before?: number;
  readonly limit: number;
  readonly errorsOnly: boolean;
}

export type RunSeenSelection = { readonly runIds: readonly string[] } | { readonly all: true };

const ACTIVE_STATUSES = ["queued", "running"] as const satisfies readonly SyncRunStatusValue[];
const ENDED_STATUSES = ["succeeded", "failed", "cancelled", "skipped"] as const satisfies readonly SyncRunStatusValue[];
/** Ties in `queued_at` fall back to insertion order. */
const rowid = sql`${syncRuns}.rowid`;

// ---------------------------------------------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------------------------------------------

export function insertSyncJob(db: Db, input: { readonly job: NewSyncJob; readonly share: NewSmbShare }): void {
  db.transaction((tx) => {
    tx.insert(smbShares).values(input.share).run();
    tx.insert(syncJobs).values(input.job).run();
  });
}

/** Returns false when there is no such job. */
export function updateSyncJob(db: Db, jobId: string, change: { readonly job?: SyncJobChange; readonly share?: SmbShareChange }): boolean {
  return db.transaction((tx) => {
    const found = tx.select({ shareId: syncJobs.shareId }).from(syncJobs).where(eq(syncJobs.id, jobId)).get();
    if (found === undefined) return false;
    if (change.job !== undefined && Object.keys(change.job).length > 0) {
      tx.update(syncJobs).set(change.job).where(eq(syncJobs.id, jobId)).run();
    }
    if (change.share !== undefined && Object.keys(change.share).length > 0) {
      tx.update(smbShares).set(change.share).where(eq(smbShares.id, found.shareId)).run();
    }
    return true;
  });
}

/** Deletes the job and its share. Its runs keep their rows, with `job_id` set to null. */
export function deleteSyncJob(db: Db, jobId: string): boolean {
  return db.transaction((tx) => {
    const deleted = tx.delete(syncJobs).where(eq(syncJobs.id, jobId)).returning({ shareId: syncJobs.shareId }).get();
    if (deleted === undefined) return false;
    tx.delete(smbShares).where(eq(smbShares.id, deleted.shareId)).run();
    return true;
  });
}

/** The condition that a row's Pool column is in the scope; undefined for no scope. */
function inPoolScope(column: typeof syncJobs.poolId | typeof syncRuns.poolId, scope: PoolScope): SQL | undefined {
  return and(
    scope.poolId === undefined ? undefined : eq(column, scope.poolId),
    scope.diskId === undefined
      ? undefined
      : inArray(column, sql`(select ${poolMembers.poolId} from ${poolMembers} where ${poolMembers.diskId} = ${scope.diskId})`),
  );
}

function selectJobs(db: Db) {
  // The Pool's Disks' labels, by label: one label for a Single Pool.
  const diskLabel = sql<string>`coalesce((select group_concat(label, ', ') from (select ${disks.label} as label from ${poolMembers} join ${disks} on ${disks.id} = ${poolMembers.diskId} where ${poolMembers.poolId} = ${syncJobs.poolId} order by lower(${disks.label}), ${disks.id})), '')`;
  return db
    .select({ job: syncJobs, share: smbShares, poolName: pools.name, diskLabel })
    .from(syncJobs)
    .innerJoin(smbShares, eq(smbShares.id, syncJobs.shareId))
    .innerJoin(pools, eq(pools.id, syncJobs.poolId));
}

export function getSyncJob(db: Db, jobId: string): SyncJobWithShare | undefined {
  return selectJobs(db).where(eq(syncJobs.id, jobId)).get();
}

/** By name without regard to case. */
export function listSyncJobs(db: Db, filter: PoolScope = {}): SyncJobWithShare[] {
  return selectJobs(db)
    .where(inPoolScope(syncJobs.poolId, filter))
    .orderBy(asc(sql`lower(${syncJobs.name})`), asc(syncJobs.id))
    .all();
}

/**
 * Without regard to case, in JavaScript: SQLite's `lower()` folds only ASCII, so the unique index alone would let
 * "Zdjęcia" and "ZDJĘCIA" both in. Jobs are few, so reading every name is cheap.
 */
export function findSyncJobIdByName(db: Db, name: string): string | undefined {
  const key = name.toLowerCase();
  return db
    .select({ id: syncJobs.id, name: syncJobs.name })
    .from(syncJobs)
    .all()
    .find((job) => job.name.toLowerCase() === key)?.id;
}

export type ScheduledJob = Pick<SyncJobRow, "id" | "name" | "poolId" | "schedule" | "scheduleSetAt">;

/** Enabled jobs with a schedule, optionally of one Pool, one Disk's Pools or one job, by name without regard to case. */
export function listScheduledJobs(db: Db, filter: PoolScope & { readonly jobId?: string } = {}): ScheduledJob[] {
  return db
    .select({
      id: syncJobs.id,
      name: syncJobs.name,
      poolId: syncJobs.poolId,
      schedule: syncJobs.schedule,
      scheduleSetAt: syncJobs.scheduleSetAt,
    })
    .from(syncJobs)
    .where(
      and(
        eq(syncJobs.enabled, true),
        isNotNull(syncJobs.schedule),
        inPoolScope(syncJobs.poolId, filter),
        filter.jobId === undefined ? undefined : eq(syncJobs.id, filter.jobId),
      ),
    )
    .orderBy(asc(sql`lower(${syncJobs.name})`), asc(syncJobs.id))
    .all();
}

/** The destinations of the Pool's jobs: they can't overlap within one Pool (sync 0008). */
export function listJobDestinations(db: Db, poolId: string): JobDestination[] {
  return db
    .select({ id: syncJobs.id, name: syncJobs.name, destinationPath: syncJobs.destinationPath })
    .from(syncJobs)
    .where(eq(syncJobs.poolId, poolId))
    .all();
}

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------

export function insertSyncRun(db: Db, run: NewSyncRun): SyncRunRow {
  return db.insert(syncRuns).values(run).returning().get();
}

export function updateSyncRun(db: Db, runId: string, patch: SyncRunChange): void {
  if (Object.keys(patch).length === 0) return;
  db.update(syncRuns).set(patch).where(eq(syncRuns.id, runId)).run();
}

export function getSyncRun(db: Db, runId: string): SyncRunRow | undefined {
  return db.select().from(syncRuns).where(eq(syncRuns.id, runId)).get();
}

/** The job's queued or running run, the newest when there are several. */
export function findActiveRunForJob(db: Db, jobId: string): SyncRunRow | undefined {
  return db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.jobId, jobId), inArray(syncRuns.status, ACTIVE_STATUSES)))
    .orderBy(desc(syncRuns.queuedAt), desc(rowid))
    .get();
}

/** The Pool's queue, in the order the runs run. */
export function listQueuedRuns(db: Db, poolId: string): SyncRunRow[] {
  return db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.poolId, poolId), eq(syncRuns.status, "queued")))
    .orderBy(asc(syncRuns.queuedAt), asc(rowid))
    .all();
}

export function getRunningRun(db: Db, poolId: string): SyncRunRow | undefined {
  return db
    .select()
    .from(syncRuns)
    .where(and(eq(syncRuns.poolId, poolId), eq(syncRuns.status, "running")))
    .get();
}

/** Every Pool's runs in these statuses, in queue order: restart recovery. */
export function listRunsWithStatus(db: Db, statuses: readonly SyncRunStatusValue[]): SyncRunRow[] {
  if (statuses.length === 0) return [];
  return db.select().from(syncRuns).where(inArray(syncRuns.status, statuses)).orderBy(asc(syncRuns.queuedAt), asc(rowid)).all();
}

function lastEndedRun(db: Db, where: SQL): SyncRunRow | undefined {
  return db
    .select()
    .from(syncRuns)
    .where(and(where, inArray(syncRuns.status, ENDED_STATUSES)))
    .orderBy(desc(syncRuns.endedAt), desc(rowid))
    .get();
}

export function lastEndedRunForJob(db: Db, jobId: string): SyncRunRow | undefined {
  return lastEndedRun(db, eq(syncRuns.jobId, jobId));
}

/** The last ended run of one Pool, or of any Pool on one Disk. */
export function lastEndedRunIn(db: Db, scope: PoolScope): SyncRunRow | undefined {
  return lastEndedRun(db, inPoolScope(syncRuns.poolId, scope) ?? sql`1`);
}

/** The latest scheduled time the job's runs were written for, whatever their status: the times already handled. */
export function lastScheduledFor(db: Db, jobId: string): string | undefined {
  return (
    db
      .select({ latest: max(syncRuns.scheduledFor) })
      .from(syncRuns)
      .where(eq(syncRuns.jobId, jobId))
      .get()?.latest ?? undefined
  );
}

export interface FinishedRunTimes {
  readonly jobId: string;
  readonly startedAt: string;
  readonly endedAt: string;
}

/**
 * Each job's latest finished run: succeeded or failed, started and ended, not a dry run. Cancelled runs were cut
 * short and dry runs copy nothing, so neither says how long the job takes.
 */
export function lastFinishedRunTimes(db: Db, jobIds: readonly string[]): FinishedRunTimes[] {
  if (jobIds.length === 0) return [];
  // SQLite takes the bare columns of a max() aggregate from the row holding the maximum.
  return db
    .select({ jobId: syncRuns.jobId, startedAt: syncRuns.startedAt, endedAt: max(syncRuns.endedAt) })
    .from(syncRuns)
    .where(
      and(
        inArray(syncRuns.jobId, [...jobIds]),
        inArray(syncRuns.status, ["succeeded", "failed"]),
        eq(syncRuns.dryRun, false),
        isNotNull(syncRuns.startedAt),
        isNotNull(syncRuns.endedAt),
      ),
    )
    .groupBy(syncRuns.jobId)
    .all()
    .flatMap(({ jobId, startedAt, endedAt }) =>
      jobId === null || startedAt === null || endedAt === null ? [] : [{ jobId, startedAt, endedAt }],
    );
}

/**
 * Runs that overlap `[from, to)`, oldest start first: started before `to` and ended at or after `from` (or still
 * running at `now`, when `now` is at or after `from`), and runs that ended without starting inside the window.
 * Queued runs are left out. Times are ISO UTC with milliseconds, as stored.
 */
export function listRunsInWindow(
  db: Db,
  query: PoolScope & { readonly from: string; readonly to: string; readonly now: string },
): SyncRunRow[] {
  const { from, to, now } = query;
  return db
    .select()
    .from(syncRuns)
    .where(
      and(
        inPoolScope(syncRuns.poolId, query),
        or(
          and(
            isNotNull(syncRuns.startedAt),
            lt(syncRuns.startedAt, to),
            now >= from ? or(isNull(syncRuns.endedAt), gte(syncRuns.endedAt, from)) : gte(syncRuns.endedAt, from),
          ),
          and(isNull(syncRuns.startedAt), gte(syncRuns.endedAt, from), lt(syncRuns.endedAt, to)),
        ),
      ),
    )
    .orderBy(asc(sql`coalesce(${syncRuns.startedAt}, ${syncRuns.endedAt})`), asc(rowid))
    .all();
}

/** A notice (sync 0005): an unseen failed or skipped run, or an unseen ended run with a warning. */
const UNSEEN_NOTICE: SQL = sql`(${and(
  isNull(syncRuns.seenAt),
  or(
    inArray(syncRuns.status, ["failed", "skipped"]),
    and(inArray(syncRuns.status, ["succeeded", "cancelled"]), isNotNull(syncRuns.warningCode)),
  ),
)})`;

const FILTER_CONDITIONS: Record<SyncRunFilter, SQL | undefined> = {
  all: undefined,
  active: inArray(syncRuns.status, ACTIVE_STATUSES),
  failed: eq(syncRuns.status, "failed"),
  skipped: eq(syncRuns.status, "skipped"),
  "dry-run": eq(syncRuns.dryRun, true),
  notices: UNSEEN_NOTICE,
};

/** Newest queued first. `counts` are per filter within `jobId`, `poolId` and `diskId`. */
export function listRunsPage(
  db: Db,
  query: PoolScope & {
    readonly filter: SyncRunFilter;
    readonly jobId?: string;
    /** From 1. */
    readonly page: number;
    readonly pageSize: number;
  },
): SyncRunPage {
  const scope = and(query.jobId === undefined ? undefined : eq(syncRuns.jobId, query.jobId), inPoolScope(syncRuns.poolId, query));
  const totals = db
    .select({
      all: count(),
      active: sql<number>`coalesce(sum(${syncRuns.status} in ('queued', 'running')), 0)`,
      failed: sql<number>`coalesce(sum(${syncRuns.status} = 'failed'), 0)`,
      skipped: sql<number>`coalesce(sum(${syncRuns.status} = 'skipped'), 0)`,
      dryRun: sql<number>`coalesce(sum(${syncRuns.dryRun} = 1), 0)`,
      notices: sql<number>`coalesce(sum(${UNSEEN_NOTICE}), 0)`,
    })
    .from(syncRuns)
    .where(scope)
    .get();
  const counts: SyncRunCounts = {
    all: totals?.all ?? 0,
    active: totals?.active ?? 0,
    failed: totals?.failed ?? 0,
    skipped: totals?.skipped ?? 0,
    "dry-run": totals?.dryRun ?? 0,
    notices: totals?.notices ?? 0,
  };
  const rows = db
    .select()
    .from(syncRuns)
    .where(and(scope, FILTER_CONDITIONS[query.filter]))
    .orderBy(desc(syncRuns.queuedAt), desc(rowid))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize)
    .all();
  return { rows, total: counts[query.filter], counts };
}

/**
 * Marks the runs seen where they aren't yet; returns how many. Only ended runs: a run marked seen while it is still
 * active would never become a notice when it then fails.
 */
export function markRunsSeen(db: Db, selection: RunSeenSelection, at: string): number {
  if ("runIds" in selection && selection.runIds.length === 0) return 0;
  return db
    .update(syncRuns)
    .set({ seenAt: at })
    .where(
      and(
        isNull(syncRuns.seenAt),
        inArray(syncRuns.status, ENDED_STATUSES),
        "runIds" in selection ? inArray(syncRuns.id, [...selection.runIds]) : undefined,
      ),
    )
    .run().changes;
}

/** The unseen notices, the same runs `filter: "notices"` lists. */
export function countUnseenNotices(db: Db): number {
  return db.select({ count: count() }).from(syncRuns).where(UNSEEN_NOTICE).get()?.count ?? 0;
}

// ---------------------------------------------------------------------------------------------------------------
// Log
// ---------------------------------------------------------------------------------------------------------------

/**
 * Commits a batch of log lines with the run's progress in one transaction, then applies the cap. A line whose seq is
 * already stored is left as it is, so a replayed batch adds nothing; `inserted` holds only the new lines, by seq.
 */
export function appendRunBatch(
  db: Db,
  batch: {
    readonly runId: string;
    readonly lines: readonly NewSyncRunLogLine[];
    readonly runPatch?: SyncRunChange;
    readonly limits: RunLogLimits;
  },
): { inserted: SyncRunLogRow[] } {
  return db.transaction((tx) => {
    const inserted =
      batch.lines.length === 0
        ? []
        : tx
            .insert(syncRunLog)
            .values(batch.lines.map((line) => ({ ...line, runId: batch.runId })))
            .onConflictDoNothing({ target: [syncRunLog.runId, syncRunLog.seq] })
            .returning()
            .all()
            .toSorted((a, b) => a.seq - b.seq);
    const newest = inserted.at(-1)?.seq;
    const patch: SyncRunChange = { ...batch.runPatch };
    const sets = Object.keys(patch).length > 0 || newest !== undefined;
    if (sets) {
      tx.update(syncRuns)
        .set({ ...patch, ...(newest === undefined ? {} : { logSeq: sql`max(${syncRuns.logSeq}, ${newest})` }) })
        .where(eq(syncRuns.id, batch.runId))
        .run();
    }
    if (inserted.length > 0) trimLog(tx, batch.runId, batch.limits);
    return { inserted };
  });
}

/** Applies the cap (sync 0006); returns how many lines it deleted. */
export function trimRunLog(db: Db, runId: string, limits: RunLogLimits): number {
  return db.transaction((tx) => trimLog(tx, runId, limits));
}

/**
 * Over `maxLines`, deletes the oldest non-error lines after the head, then, when only errors are left after the
 * head, the oldest of those errors too. The head is never deleted.
 */
function trimLog(db: Executor, runId: string, limits: RunLogLimits): number {
  const stored = db.select({ count: count() }).from(syncRunLog).where(eq(syncRunLog.runId, runId)).get()?.count ?? 0;
  const excess = stored - limits.maxLines;
  if (excess <= 0) return 0;

  const headEnd =
    limits.headLines > 0
      ? db
          .select({ seq: syncRunLog.seq })
          .from(syncRunLog)
          .where(eq(syncRunLog.runId, runId))
          .orderBy(asc(syncRunLog.seq))
          .limit(1)
          .offset(limits.headLines - 1)
          .get()?.seq
      : undefined;
  if (limits.headLines > 0 && headEnd === undefined) return 0;
  const afterHead = headEnd === undefined ? undefined : gt(syncRunLog.seq, headEnd);

  const deleteOldest = (kindCondition: SQL, limit: number): number => {
    const oldest = db
      .select({ seq: syncRunLog.seq })
      .from(syncRunLog)
      .where(and(eq(syncRunLog.runId, runId), afterHead, kindCondition))
      .orderBy(asc(syncRunLog.seq))
      .limit(limit);
    return db
      .delete(syncRunLog)
      .where(and(eq(syncRunLog.runId, runId), inArray(syncRunLog.seq, oldest)))
      .run().changes;
  };

  let deleted = deleteOldest(ne(syncRunLog.kind, "error"), excess);
  if (deleted < excess) deleted += deleteOldest(eq(syncRunLog.kind, "error"), excess - deleted);
  if (deleted > 0) {
    db.update(syncRuns)
      .set({ logTrimmed: sql`${syncRuns.logTrimmed} + ${deleted}` })
      .where(eq(syncRuns.id, runId))
      .run();
  }
  return deleted;
}

/**
 * A page of the run's stored lines, always oldest first. `after` pages forward; `before` gives the newest `limit`
 * lines before it; neither gives the newest `limit` lines.
 */
export function listRunLog(db: Db, runId: string, query: RunLogQueryOptions): { lines: SyncRunLogRow[]; hasOlder: boolean } {
  const matching = and(eq(syncRunLog.runId, runId), query.errorsOnly ? eq(syncRunLog.kind, "error") : undefined);
  const bounds = and(
    matching,
    query.after === undefined ? undefined : gt(syncRunLog.seq, query.after),
    query.before === undefined ? undefined : lt(syncRunLog.seq, query.before),
  );
  const forward = query.after !== undefined;
  const page = db
    .select()
    .from(syncRunLog)
    .where(bounds)
    .orderBy(forward ? asc(syncRunLog.seq) : desc(syncRunLog.seq))
    .limit(query.limit)
    .all();
  const lines = forward ? page : page.toReversed();

  // With nothing returned, "older than the first" means older than where the page would have started.
  const first = lines[0]?.seq ?? (forward ? (query.after ?? 0) + 1 : query.before);
  const hasOlder =
    first !== undefined &&
    db
      .select({ seq: syncRunLog.seq })
      .from(syncRunLog)
      .where(and(matching, lt(syncRunLog.seq, first)))
      .limit(1)
      .get() !== undefined;
  return { lines, hasOlder };
}

/** Retention: deletes the log lines of runs that ended before the cutoff and marks them removed. Returns how many runs. */
export function removeLogsOfRunsEndedBefore(db: Db, cutoffIso: string, removedAt: string): number {
  return db.transaction((tx) => {
    const due = and(isNotNull(syncRuns.endedAt), lt(syncRuns.endedAt, cutoffIso), isNull(syncRuns.logRemovedAt));
    tx.delete(syncRunLog)
      .where(inArray(syncRunLog.runId, tx.select({ id: syncRuns.id }).from(syncRuns).where(due)))
      .run();
    return tx.update(syncRuns).set({ logRemovedAt: removedAt }).where(due).run().changes;
  });
}
