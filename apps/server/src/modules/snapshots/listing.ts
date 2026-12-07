import {
  snapshotKindOf,
  type HelperResult,
  type SnapshotAction,
  type SnapshotKind,
  type SnapshotProtection,
  type SnapshotSummary,
} from "@notlost/contracts";
import type { HelperClient } from "../../helper/index.ts";

/** The tag of NotLost's holds; the helper's hold and release always use it. */
export const HOLD_TAG = "notlost";

/** One `dataset@name` of the pool, as `zfs list -t snapshot` gives it. */
export type PoolSnapshot = HelperResult<"zfs.listSnapshots">["snapshots"][number];

/** One dataset of the pool, as `zfs list` gives it. */
export type PoolDataset = HelperResult<"zfs.listDatasets">["datasets"][number];

/** `dataset@name`, as ZFS and the audit log write it. */
export const fullNameOf = (target: { readonly dataset: string; readonly name: string }): string => `${target.dataset}@${target.name}`;

/** Whether `dataset` is `ancestor` or one of the datasets below it, by name parts, never as a text prefix. */
export function isWithin(dataset: string, ancestor: string): boolean {
  return dataset === ancestor || dataset.startsWith(`${ancestor}/`);
}

const depthOf = (dataset: string): number => dataset.split("/").length;

/** Shallowest dataset first; at the same depth by name. */
export function shallowestFirst(a: { readonly dataset: string }, b: { readonly dataset: string }): number {
  return depthOf(a.dataset) - depthOf(b.dataset) || (a.dataset < b.dataset ? -1 : a.dataset > b.dataset ? 1 : 0);
}

export async function readPoolSnapshots(helper: HelperClient, pool: string): Promise<PoolSnapshot[]> {
  return (await helper.call("zfs.listSnapshots", { pool })).snapshots;
}

export async function readPoolDatasets(helper: HelperClient, pool: string): Promise<PoolDataset[]> {
  return (await helper.call("zfs.listDatasets", { pool })).datasets;
}

/** One row of the list: a name across the datasets of the scope that hold it (snapshots 0005). */
export interface SnapshotGroup {
  readonly name: string;
  /** Shallowest first; one in a dataset scope. */
  readonly members: readonly PoolSnapshot[];
  /** The shallowest dataset's. */
  readonly label: string | null;
  readonly kind: SnapshotKind;
  /** The earliest creation among the members. */
  readonly createdAt: Date;
  readonly usedBytes: number;
  readonly referencedBytes: number;
}

/**
 * The snapshots of a scope grouped by name, newest first: the whole disk (`dataset` null) or one dataset's own,
 * matched by its exact name, never those below it.
 */
export function groupSnapshots(snapshots: readonly PoolSnapshot[], dataset: string | null): SnapshotGroup[] {
  const byName = new Map<string, PoolSnapshot[]>();
  for (const snapshot of snapshots) {
    if (dataset !== null && snapshot.dataset !== dataset) continue;
    byName.set(snapshot.name, [...(byName.get(snapshot.name) ?? []), snapshot]);
  }
  const groups = [...byName].map(([name, unordered]): SnapshotGroup => {
    const members = unordered.toSorted(shallowestFirst);
    return {
      name,
      members,
      label: members[0]?.label ?? null,
      kind: snapshotKindOf(name),
      createdAt: new Date(Math.min(...members.map((member) => member.createdAtEpochSeconds)) * 1000),
      usedBytes: members.reduce((sum, member) => sum + member.usedBytes, 0),
      referencedBytes: members.reduce((sum, member) => sum + member.referencedBytes, 0),
    };
  });
  return groups.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** Whether a `dataset@name` has NotLost's hold; only a held one is asked for its holds. */
export async function hasNotLostHold(helper: HelperClient, snapshot: PoolSnapshot): Promise<boolean> {
  if (snapshot.holdCount === 0) return false;
  const { holds } = await helper.call("zfs.listHolds", { dataset: snapshot.dataset, name: snapshot.name });
  return holds.some((hold) => hold.tag === HOLD_TAG);
}

/**
 * Whose holds a row's snapshots have (snapshots 0003, 0005): `protected` when every one has NotLost's tag,
 * `partly-protected` when only some do, `other-tag` when none does but some are held.
 */
export async function protectionOf(helper: HelperClient, group: SnapshotGroup): Promise<SnapshotProtection> {
  const held = group.members.filter((member) => member.holdCount > 0);
  if (held.length === 0) return "none";
  let withTag = 0;
  for (const member of held) if (await hasNotLostHold(helper, member)) withTag++;
  if (withTag === group.members.length) return "protected";
  return withTag > 0 ? "partly-protected" : "other-tag";
}

/** Whether any of the row's `dataset@name` is open in Browse. */
export const isViewed = (group: SnapshotGroup, viewed: ReadonlySet<string>): boolean =>
  group.members.some((member) => viewed.has(fullNameOf(member)));

/** Other snapshots get the same actions; the client confirms them (snapshots 0005). */
function actionsOf(protection: SnapshotProtection, beingViewed: boolean): SnapshotAction[] {
  if (protection === "protected") return ["unprotect"];
  if (protection === "partly-protected") return ["protect", "unprotect"];
  if (protection === "other-tag") return [];
  return beingViewed ? ["protect"] : ["protect", "remove"];
}

export function toSummary(group: SnapshotGroup, protection: SnapshotProtection, beingViewed: boolean): SnapshotSummary {
  return {
    name: group.name,
    datasets: group.members.map((member) => member.dataset),
    label: group.label,
    kind: group.kind,
    createdAt: group.createdAt.toISOString(),
    usedBytes: group.usedBytes,
    referencedBytes: group.referencedBytes,
    protection,
    beingViewed,
    actions: actionsOf(protection, beingViewed),
  };
}

/** `notlost-auto-20260101T000000Z`: the UTC time to the second. */
export function snapshotName(kind: "auto" | "manual", now: Date): string {
  return `notlost-${kind}-${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`;
}
