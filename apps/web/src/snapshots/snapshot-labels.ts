import type {
  DatasetSummary,
  RemovalRefusalReason,
  RetentionPolicy,
  RetentionSettings,
  SnapshotKind,
  SnapshotSummary,
} from "@notlost/contracts";

const units = [
  ["days", "day", "days"],
  ["weeks", "week", "weeks"],
  ["months", "month", "months"],
  ["years", "year", "years"],
] as const;

/** A count with its unit, singular for one: "1 day", "4 weeks". */
function countOf(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A retention policy as people read it: "7 days, 4 weeks, 6 months, 2 years"; a count of 0 is left out. */
export function formatRetention(policy: RetentionPolicy): string {
  const parts = units.filter(([key]) => policy[key] > 0).map(([key, one, many]) => countOf(policy[key], one, many));
  return parts.length === 0 ? "No automatic snapshots" : parts.join(", ");
}

/** Every count of a policy, zeros too: "7 days, 4 weeks, 6 months, 0 years", where each count is shown on its own. */
export function formatRetentionCounts(policy: RetentionPolicy): string {
  return units.map(([key, one, many]) => countOf(policy[key], one, many)).join(", ");
}

export const kindLabels: Record<SnapshotKind, string> = { automatic: "Automatic", manual: "Manual", other: "Other" };

const refusalTexts: Record<Exclude<RemovalRefusalReason, "zfs-refused">, string> = {
  "not-found": "It no longer exists.",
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

/** Any snapshot that isn't held and isn't being viewed can be selected, Other ones too: the server says so with `remove`. */
export function isSelectable(snapshot: Pick<SnapshotSummary, "actions">): boolean {
  return snapshot.actions.includes("remove");
}

/** A snapshot NotLost didn't make, such as sanoid's `autosnap_*`: acting on it needs a confirmation (snapshots 0005). */
export function isOther(snapshot: Pick<SnapshotSummary, "kind">): boolean {
  return snapshot.kind === "other";
}

/** "1 snapshot", "3 snapshots". */
export function snapshotCount(count: number): string {
  return countOf(count, "snapshot", "snapshots");
}

/** "1 dataset", "4 datasets". */
export function datasetCount(count: number): string {
  return countOf(count, "dataset", "datasets");
}

/** A full dataset name as the pickers show it: its path below the pool, or the pool's name for the root dataset. */
export function datasetPath(name: string): string {
  const slash = name.indexOf("/");
  return slash === -1 ? name : name.slice(slash + 1);
}

/** `pool/dataset@name`: one target of an action. */
export function targetName(target: { readonly dataset: string; readonly name: string }): string {
  return `${target.dataset}@${target.name}`;
}

/** "A, B and C". */
export function listOfNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** Where a dataset's retention comes from, as the Scope picker says it: "Own retention", "Retention from backups". */
export function retentionSourceText(retention: DatasetSummary["retention"]): string {
  if (retention.source === "own") return "Own retention";
  if (retention.source === "parent" && retention.from !== null) return `Retention from ${datasetPath(retention.from)}`;
  return "Pool retention";
}

/** The policy a dataset would use without its own: its nearest parent's own, else the Pool's (snapshots 0005). */
export function inheritedRetention(
  dataset: Pick<DatasetSummary, "path">,
  settings: RetentionSettings,
): { from: string | null; policy: RetentionPolicy } {
  const parts = dataset.path.split("/");
  for (let depth = parts.length - 1; depth > 0; depth -= 1) {
    const path = parts.slice(0, depth).join("/");
    const own = settings.datasets.find((item) => item.path === path);
    if (own !== undefined) return { from: path, policy: own.policy };
  }
  return { from: null, policy: settings.disk };
}
