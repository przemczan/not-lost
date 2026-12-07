import type { RemovalRefusalReason, RetentionPolicy, SnapshotKind, SnapshotSummary } from "@notlost/contracts";

const units = [
  ["days", "day", "days"],
  ["weeks", "week", "weeks"],
  ["months", "month", "months"],
] as const;

/** A count with its unit, singular for one: "1 day", "4 weeks". */
function countOf(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A retention policy as people read it: "7 days, 4 weeks, 6 months"; a count of 0 is left out. */
export function formatRetention(policy: RetentionPolicy): string {
  const parts = units.filter(([key]) => policy[key] > 0).map(([key, one, many]) => countOf(policy[key], one, many));
  return parts.length === 0 ? "No automatic snapshots" : parts.join(", ");
}

export const kindLabels: Record<SnapshotKind, string> = { automatic: "Automatic", manual: "Manual", other: "Other" };

const refusalTexts: Record<Exclude<RemovalRefusalReason, "zfs-refused">, string> = {
  "not-found": "It no longer exists.",
  "not-notlost": "It wasn't taken by NotLost, so NotLost doesn't remove it.",
  protected: "It is protected. Unprotect it first.",
  "being-viewed": "It is open in Files. Close it there first.",
};

/** Why a snapshot can't be removed, in plain words; `message` is ZFS's own for a refusal of the dry run. */
export function refusalText(reason: RemovalRefusalReason, message: string): string {
  return reason === "zfs-refused" ? `ZFS refused: ${message}` : refusalTexts[reason];
}

/** How a snapshot is named on buttons and in lists: its label, else its name. */
export function snapshotTitle(snapshot: Pick<SnapshotSummary, "name" | "label">): string {
  return snapshot.label ?? snapshot.name;
}

/** Only unprotected NotLost snapshots that aren't being viewed can be selected: the server says so with `remove`. */
export function isSelectable(snapshot: Pick<SnapshotSummary, "actions">): boolean {
  return snapshot.actions.includes("remove");
}

/** "1 snapshot", "3 snapshots". */
export function snapshotCount(count: number): string {
  return countOf(count, "snapshot", "snapshots");
}
