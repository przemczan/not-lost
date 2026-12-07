import { snapshotKindOf, type SnapshotAction, type SnapshotKind, type SnapshotProtection, type SnapshotSummary } from "@notlost/contracts";
import type { HelperClient } from "../../helper/index.ts";

/** The tag of NotLost's holds; the helper's hold and release always use it. */
const HOLD_TAG = "notlost";

/** The same-named snapshots of the pool's datasets, as one. */
export interface SnapshotGroup {
  readonly name: string;
  readonly label: string | null;
  readonly kind: SnapshotKind;
  /** The pool root's creation. */
  readonly createdAt: Date;
  readonly usedBytes: number;
  readonly referencedBytes: number;
  /** Any hold of any tag on any dataset. */
  readonly held: boolean;
}

/** The pool's snapshots grouped by name, newest first. */
export async function readSnapshots(helper: HelperClient, pool: string): Promise<SnapshotGroup[]> {
  const { snapshots } = await helper.call("zfs.listSnapshots", { pool });
  const byName = new Map<string, (typeof snapshots)[number][]>();
  for (const snapshot of snapshots) byName.set(snapshot.name, [...(byName.get(snapshot.name) ?? []), snapshot]);
  const groups = [...byName].map(([name, members]): SnapshotGroup => {
    const root = members.find((member) => member.dataset === pool) ?? members[0]!;
    return {
      name,
      label: root.label,
      kind: snapshotKindOf(name),
      createdAt: new Date(root.createdAtEpochSeconds * 1000),
      usedBytes: members.reduce((sum, member) => sum + member.usedBytes, 0),
      referencedBytes: members.reduce((sum, member) => sum + member.referencedBytes, 0),
      held: members.some((member) => member.holdCount > 0),
    };
  });
  return groups.toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** Whose holds a held snapshot has: `protected` once NotLost's tag is among them (snapshots 0003). */
export async function protectionOf(helper: HelperClient, pool: string, group: SnapshotGroup): Promise<SnapshotProtection> {
  if (!group.held) return "none";
  const { holds } = await helper.call("zfs.listHolds", { pool, name: group.name });
  if (holds.some((hold) => hold.tag === HOLD_TAG)) return "protected";
  return holds.length > 0 ? "other-tag" : "none";
}

function actionsOf(kind: SnapshotKind, protection: SnapshotProtection, beingViewed: boolean): SnapshotAction[] {
  if (kind === "other") return [];
  if (protection === "protected") return ["unprotect"];
  if (protection === "other-tag") return [];
  return beingViewed ? ["protect"] : ["protect", "remove"];
}

export function toSummary(group: SnapshotGroup, protection: SnapshotProtection, beingViewed: boolean): SnapshotSummary {
  return {
    name: group.name,
    label: group.label,
    kind: group.kind,
    createdAt: group.createdAt.toISOString(),
    usedBytes: group.usedBytes,
    referencedBytes: group.referencedBytes,
    protection,
    beingViewed,
    actions: actionsOf(group.kind, protection, beingViewed),
  };
}

/** `notlost-auto-20260101T000000Z`: the UTC time to the second. */
export function snapshotName(kind: "auto" | "manual", now: Date): string {
  return `notlost-${kind}-${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "")}`;
}
