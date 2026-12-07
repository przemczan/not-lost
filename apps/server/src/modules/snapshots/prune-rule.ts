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

interface Rule {
  readonly startOf: (t: number) => number;
  /** Start of the period `i` periods before the one starting at `start`. */
  readonly back: (start: number, i: number) => number;
}

const RULES: readonly Rule[] = [
  { startOf: utcDayStart, back: (s, i) => s - i * DAY_MS },
  { startOf: isoWeekStart, back: (s, i) => s - i * 7 * DAY_MS },
  {
    startOf: utcMonthStart,
    back: (s, i) => {
      const d = new Date(s);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1);
    },
  },
  { startOf: utcYearStart, back: (s, i) => Date.UTC(new Date(s).getUTCFullYear() - i, 0, 1) },
];

/** Newer first; on equal times the greater name first. */
function newestFirst(a: { time: number; name: string }, b: { time: number; name: string }): number {
  return b.time - a.time || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0);
}

/**
 * Which unheld automatic snapshots of one dataset a prune keeps, destroys or leaves because they are being viewed
 * (snapshots 0002, 0005). Pure: `now` and `viewed`, the dataset's names being viewed, are given.
 */
export function selectPrune(
  snapshots: readonly PruneCandidate[],
  policy: RetentionPolicy,
  now: Date,
  viewed: ReadonlySet<string>,
): PruneSelection {
  const nowMs = now.getTime();
  // A snapshot from the future (clock skew) counts as created now.
  const candidates = snapshots
    .filter((snapshot) => snapshot.kind === "automatic" && !snapshot.held)
    .map((snapshot) => ({ name: snapshot.name, time: Math.min(snapshot.createdAt.getTime(), nowMs) }))
    .toSorted(newestFirst);

  const counts = [policy.days, policy.weeks, policy.months, policy.years];
  const kept = new Set<string>();
  RULES.forEach((rule, r) => {
    const wanted = new Set<number>();
    const current = rule.startOf(nowMs);
    for (let i = 0; i < counts[r]!; i++) wanted.add(rule.back(current, i));
    const seen = new Set<number>();
    for (const c of candidates) {
      const start = rule.startOf(c.time);
      if (!wanted.has(start) || seen.has(start)) continue;
      seen.add(start); // candidates are newest first, so this is the period's newest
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
