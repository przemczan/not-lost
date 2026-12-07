import type { RetentionPolicy, SnapshotKind } from "@notlost/contracts";

export interface PruneCandidate {
  readonly name: string;
  readonly kind: SnapshotKind;
  readonly createdAt: Date;
  /** Any hold, of any tag. */
  readonly held: boolean;
}

export interface PruneSelection {
  /** Unheld automatic snapshots the policy keeps, newest first. */
  readonly keep: string[];
  /** Unheld automatic snapshots to destroy, oldest first. */
  readonly destroy: string[];
  /** Ones the policy would destroy but are being viewed: considered again at the next prune. */
  readonly skippedViewed: string[];
}

const DAY_MS = 86_400_000;

/** Start (ms, UTC) of the calendar day containing `t`. */
export function utcDayStart(t: number): number {
  return Math.floor(t / DAY_MS) * DAY_MS;
}

/** Start (ms, UTC) of the Monday-start ISO week containing `t`. Epoch day 0 was a Thursday. */
export function isoWeekStart(t: number): number {
  const day = utcDayStart(t) / DAY_MS;
  return (day - ((((day + 3) % 7) + 7) % 7)) * DAY_MS;
}

/** Start (ms, UTC) of the calendar month containing `t`. */
export function utcMonthStart(t: number): number {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

/** Start (ms, UTC) of the calendar year containing `t`. */
export function utcYearStart(t: number): number {
  return Date.UTC(new Date(t).getUTCFullYear(), 0, 1);
}

/** Start of the period containing `t`, per count of the policy: days, weeks, months, years. */
const PERIOD_STARTS: readonly ((t: number) => number)[] = [utcDayStart, isoWeekStart, utcMonthStart, utcYearStart];

/** Newer first; on equal times the greater name first. */
function newestFirst(a: { time: number; name: string }, b: { time: number; name: string }): number {
  return b.time - a.time || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
}

/**
 * Which unheld automatic snapshots of one dataset a prune keeps, destroys or leaves because they are being viewed
 * (snapshots 0002, 0005). Each count keeps the newest candidate of the last N periods that hold one, so periods without
 * a snapshot, such as months a rotation disk spent on a shelf, use up no count. Pure: `viewed`, the dataset's names
 * being viewed, is given.
 */
export function selectPrune(snapshots: readonly PruneCandidate[], policy: RetentionPolicy, viewed: ReadonlySet<string>): PruneSelection {
  const candidates = snapshots
    .filter((snapshot) => snapshot.kind === "automatic" && !snapshot.held)
    .map((snapshot) => ({ name: snapshot.name, time: snapshot.createdAt.getTime() }))
    .toSorted(newestFirst);

  const counts = [policy.days, policy.weeks, policy.months, policy.years];
  const kept = new Set<string>();
  PERIOD_STARTS.forEach((startOf, r) => {
    const taken = new Set<number>();
    for (const c of candidates) {
      if (taken.size >= counts[r]!) break;
      const start = startOf(c.time);
      if (taken.has(start)) continue;
      taken.add(start); // candidates are newest first, so this is the period's newest
      kept.add(c.name);
    }
  });

  const keep: string[] = [];
  const destroy: string[] = [];
  const skippedViewed: string[] = [];
  for (const c of candidates) {
    if (kept.has(c.name)) keep.push(c.name);
    else (viewed.has(c.name) ? skippedViewed : destroy).push(c.name);
  }
  destroy.reverse();
  skippedViewed.reverse();
  return { keep, destroy, skippedViewed };
}
