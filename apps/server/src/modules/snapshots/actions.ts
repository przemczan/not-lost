import { NOTLOST_SNAPSHOT_PREFIX, type ActionResult, type RemovalPreview, type RemovalRefusalReason } from "@notlost/contracts";
import { auditResults, destroyOne, stopsRequest, type SnapshotEnv, type Target } from "./env.ts";
import { messageOf } from "./errors.ts";
import { readSnapshots, type SnapshotGroup } from "./listing.ts";

interface Refusal {
  readonly reason: Exclude<RemovalRefusalReason, "zfs-refused">;
  readonly message: string;
}

/** Why the server won't remove a snapshot, before any `zfs` call (snapshots 0003); null when it may. */
function removalRefusal(group: SnapshotGroup | undefined, viewed: ReadonlySet<string>): Refusal | null {
  if (group === undefined) return { reason: "not-found", message: "There is no such snapshot on this disk." };
  if (group.kind === "other" || !group.name.startsWith(NOTLOST_SNAPSHOT_PREFIX)) {
    return { reason: "not-notlost", message: "NotLost did not take this snapshot, so it leaves it alone." };
  }
  if (group.held) return { reason: "protected", message: "The snapshot is protected by a hold. Unprotect it first." };
  if (viewed.has(group.name)) return { reason: "being-viewed", message: "The snapshot is open in Browse. Close it first." };
  return null;
}

const byName = (groups: readonly SnapshotGroup[]): Map<string, SnapshotGroup> => new Map(groups.map((group) => [group.name, group]));

/** The dry run of a removal: what would go, what is refused and why, and the space freed together. */
export async function previewRemoval(env: SnapshotEnv, target: Target, names: readonly string[]): Promise<RemovalPreview> {
  const { diskId, pool } = target;
  const groups = byName(await readSnapshots(env.helper, pool));
  const viewed = env.viewed(diskId);
  const refused: RemovalPreview["refused"] = [];
  const allowed: string[] = [];
  for (const name of new Set(names)) {
    const refusal = removalRefusal(groups.get(name), viewed);
    if (refusal === null) allowed.push(name);
    else refused.push({ name, ...refusal });
  }
  if (allowed.length === 0) return { removable: [], refused, totalReclaimBytes: 0 };
  const plan = await env.helper.call("zfs.destroySnapshots", { pool, names: allowed, dryRun: true });
  const removable: RemovalPreview["removable"] = [];
  for (const result of plan.results) {
    if (result.ok) removable.push({ name: result.name, candidates: result.candidates, reclaimBytes: result.reclaimBytes });
    else refused.push({ name: result.name, reason: "zfs-refused", message: result.message ?? "ZFS refused it." });
  }
  // In the order asked.
  const order = [...new Set(names)];
  refused.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  return { removable, refused, totalReclaimBytes: plan.totalReclaimBytes ?? 0 };
}

/**
 * Runs `act` for each name in turn. A failure of one snapshot is its result; one that stops the request is audited
 * with what was done so far and thrown.
 */
async function eachName(
  env: SnapshotEnv,
  target: Target,
  names: readonly string[],
  audit: { readonly action: "snapshot-remove" | "snapshot-protect" | "snapshot-unprotect"; readonly done: string },
  act: (name: string) => Promise<ActionResult>,
): Promise<ActionResult[]> {
  const results: ActionResult[] = [];
  for (const name of new Set(names)) {
    try {
      results.push(await act(name));
    } catch (error) {
      if (stopsRequest(error, target.pool)) {
        if (results.length > 0) auditResults(env, target, { ...audit, results, stopped: error });
        throw error;
      }
      results.push({ name, ok: false, message: messageOf(error) });
    }
  }
  auditResults(env, target, { ...audit, results });
  return results;
}

/** Removes each snapshot on its own, in turn, after the server's own checks again; one audit entry. */
export async function removeSnapshots(env: SnapshotEnv, target: Target, names: readonly string[]): Promise<ActionResult[]> {
  const groups = byName(await readSnapshots(env.helper, target.pool));
  const viewed = env.viewed(target.diskId);
  return eachName(env, target, names, { action: "snapshot-remove", done: "removed" }, async (name) => {
    const refusal = removalRefusal(groups.get(name), viewed);
    if (refusal !== null) return { name, ok: false, message: refusal.message };
    return destroyOne(env.helper, target.pool, name);
  });
}

/** Holds or releases tag `notlost` on NotLost's own snapshots; one audit entry. */
export async function setProtection(env: SnapshotEnv, target: Target, names: readonly string[], protect: boolean): Promise<ActionResult[]> {
  const groups = byName(await readSnapshots(env.helper, target.pool));
  const audit = protect
    ? ({ action: "snapshot-protect", done: "protected" } as const)
    : ({ action: "snapshot-unprotect", done: "unprotected" } as const);
  return eachName(env, target, names, audit, async (name) => {
    const group = groups.get(name);
    if (group === undefined) return { name, ok: false, message: "There is no such snapshot on this disk." };
    if (group.kind === "other") return { name, ok: false, message: "NotLost only protects and unprotects its own snapshots." };
    await env.helper.call(protect ? "zfs.hold" : "zfs.release", { pool: target.pool, name });
    return { name, ok: true, message: null };
  });
}
