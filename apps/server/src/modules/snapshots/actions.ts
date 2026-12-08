import {
  MAX_DESTROY_NAMES,
  snapshotKindOf,
  type ActionResult,
  type RemovalPreview,
  type RemovalRefusalReason,
  type SnapshotNamesBody,
} from "@notlost/contracts";
import { auditResults, destroyOne, stopsRequest, type ImportedPool, type DatasetSnapshot, type SnapshotEnv } from "./env.ts";
import { messageOf } from "./errors.ts";
import { fullNameOf, hasNotLostHold, readPoolDatasets, readPoolSnapshots, shallowestFirst, type PoolSnapshot } from "./listing.ts";
import { existingPath, reclaimBytesOf } from "./retention.ts";
import { SnapshotError } from "./types.ts";

/** One `dataset@name` of a request: the snapshot when the pool has it. */
interface ActionTarget extends DatasetSnapshot {
  readonly snapshot: PoolSnapshot | undefined;
}

interface Refusal {
  readonly reason: RemovalRefusalReason;
  readonly message: string;
}

const NOT_FOUND: Refusal = { reason: "not-found", message: "There is no such snapshot on this disk." };

/**
 * The `dataset@name` targets of a request (snapshots 0005), by name in the order asked, shallowest dataset first: in
 * the whole-disk scope each name on every dataset that holds it, in a dataset scope on that dataset only. A name
 * nothing holds is one target without a snapshot. Refuses an unknown dataset, more than 500 targets, and an Other
 * target without `confirmOther` when `confirm` asks for it.
 */
async function resolveTargets(
  env: SnapshotEnv,
  pool: ImportedPool,
  request: SnapshotNamesBody,
  options: { readonly confirm: boolean },
): Promise<ActionTarget[]> {
  const scope = request.dataset ?? null;
  if (scope !== null) existingPath(await readPoolDatasets(env.helper, pool.pool), pool.pool, scope);
  const snapshots = await readPoolSnapshots(env.helper, pool.pool);
  const targets = [...new Set(request.names)].flatMap((name): ActionTarget[] => {
    const holders = snapshots.filter((snapshot) => snapshot.name === name && (scope === null || snapshot.dataset === scope));
    if (holders.length === 0) return [{ dataset: scope ?? pool.pool, name, snapshot: undefined }];
    return holders.toSorted(shallowestFirst).map((snapshot) => ({ dataset: snapshot.dataset, name, snapshot }));
  });
  if (targets.length > MAX_DESTROY_NAMES) {
    throw new SnapshotError(
      "invalid-request",
      `A request acts on at most ${MAX_DESTROY_NAMES} snapshots; this one names ${targets.length}.`,
    );
  }
  const other = targets.find((target) => target.snapshot !== undefined && snapshotKindOf(target.name) === "other");
  if (options.confirm && other !== undefined && request.confirmOther !== true) {
    throw new SnapshotError(
      "confirmation-required",
      `${fullNameOf(other)} was not made by NotLost, and another tool may rely on it. Confirm it first.`,
    );
  }
  return targets;
}

/** Why the server won't remove a `dataset@name`, before any `zfs` call (snapshots 0003, 0005); null when it may. */
function removalRefusal(target: ActionTarget, viewed: ReadonlySet<string>): Refusal | null {
  if (target.snapshot === undefined) return NOT_FOUND;
  if (target.snapshot.holdCount > 0) return { reason: "protected", message: "The snapshot is protected by a hold. Unprotect it first." };
  if (viewed.has(fullNameOf(target))) return { reason: "being-viewed", message: "The snapshot is open in Browse. Close it first." };
  return null;
}

/** In the whole-disk scope a name goes on all its datasets or none: a refused target refuses its name everywhere. */
function refuseWholeNames(targets: readonly ActionTarget[], refusals: Map<ActionTarget, Refusal>, wholeDisk: boolean): void {
  if (!wholeDisk) return;
  const byName = new Map<string, Refusal>();
  for (const [target, refusal] of refusals) if (!byName.has(target.name)) byName.set(target.name, refusal);
  for (const target of targets) {
    const refusal = byName.get(target.name);
    if (refusal !== undefined && !refusals.has(target)) refusals.set(target, refusal);
  }
}

/**
 * The server's refusals of a removal, then the dry run's own (`zfs-refused`) of the rest, a refused name refused on
 * all its datasets in the whole-disk scope. Returns the refusals, what may go with the space each frees, and the
 * dry run's total, null when a name refused after it left other figures in it.
 */
async function planRemoval(
  env: SnapshotEnv,
  pool: ImportedPool,
  request: SnapshotNamesBody,
  targets: readonly ActionTarget[],
): Promise<{
  readonly refusals: Map<ActionTarget, Refusal>;
  readonly reclaim: Map<ActionTarget, number>;
  readonly total: number | null;
}> {
  const wholeDisk = request.dataset === undefined;
  const viewed = env.viewed(pool.poolId);
  const refusals = new Map<ActionTarget, Refusal>();
  for (const target of targets) {
    const refusal = removalRefusal(target, viewed);
    if (refusal !== null) refusals.set(target, refusal);
  }
  refuseWholeNames(targets, refusals, wholeDisk);
  const reclaim = new Map<ActionTarget, number>();
  const allowed = targets.filter((target) => !refusals.has(target));
  if (allowed.length === 0) return { refusals, reclaim, total: 0 };
  const plan = await env.helper.call("zfs.destroySnapshots", {
    targets: allowed.map(({ dataset, name }) => ({ dataset, name })),
    dryRun: true,
  });
  for (const target of allowed) {
    const result = plan.results.find((candidate) => candidate.dataset === target.dataset && candidate.name === target.name);
    if (result?.ok === true) reclaim.set(target, result.reclaimBytes);
    else refusals.set(target, { reason: "zfs-refused", message: result?.message ?? "ZFS refused it." });
  }
  refuseWholeNames(targets, refusals, wholeDisk);
  const passed = reclaim.size;
  for (const target of refusals.keys()) reclaim.delete(target);
  return { refusals, reclaim, total: reclaim.size === passed ? (plan.totalReclaimBytes ?? 0) : null };
}

/** The dry run of a removal: what would go, what is refused and why, the Other names, and the space freed together. */
export async function previewRemoval(env: SnapshotEnv, pool: ImportedPool, request: SnapshotNamesBody): Promise<RemovalPreview> {
  const targets = await resolveTargets(env, pool, request, { confirm: false });
  const { refusals, reclaim, total } = await planRemoval(env, pool, request, targets);
  const removable = [...reclaim].map(([{ dataset, name }, reclaimBytes]) => ({ dataset, name, reclaimBytes }));
  const refused = targets.flatMap((target) => {
    const refusal = refusals.get(target);
    return refusal === undefined ? [] : [{ dataset: target.dataset, name: target.name, ...refusal }];
  });
  const others = [...new Set(request.names)].filter((name) => snapshotKindOf(name) === "other");
  // A name refused after the dry run left its other datasets' figures in that total, so it is asked again.
  const totalReclaimBytes = total ?? (removable.length === 0 ? 0 : await reclaimBytesOf(env, removable));
  return { removable, refused, others, totalReclaimBytes };
}

/**
 * Runs `act` for each target in turn. A failure of one target is its result; one that stops the request is audited
 * with what was done so far and thrown.
 */
async function eachTarget(
  env: SnapshotEnv,
  pool: ImportedPool,
  targets: readonly ActionTarget[],
  audit: { readonly action: "snapshot-remove" | "snapshot-protect" | "snapshot-unprotect"; readonly done: string },
  act: (target: ActionTarget) => Promise<ActionResult>,
): Promise<ActionResult[]> {
  const results: ActionResult[] = [];
  for (const target of targets) {
    try {
      results.push(await act(target));
    } catch (error) {
      if (stopsRequest(error, pool.pool)) {
        if (results.length > 0) auditResults(env, pool, { ...audit, results, stopped: error });
        throw error;
      }
      results.push({ dataset: target.dataset, name: target.name, ok: false, message: messageOf(error) });
    }
  }
  auditResults(env, pool, { ...audit, results });
  return results;
}

/** Removes each `dataset@name` on its own, in turn, after the server's checks and the dry run again; one audit entry. */
export async function removeSnapshots(env: SnapshotEnv, pool: ImportedPool, request: SnapshotNamesBody): Promise<ActionResult[]> {
  const targets = await resolveTargets(env, pool, request, { confirm: true });
  const { refusals } = await planRemoval(env, pool, request, targets);
  return eachTarget(env, pool, targets, { action: "snapshot-remove", done: "removed" }, async (target) => {
    const refusal = refusals.get(target);
    if (refusal !== undefined) return { dataset: target.dataset, name: target.name, ok: false, message: refusal.message };
    return destroyOne(env.helper, target);
  });
}

/**
 * Holds or releases tag `notlost` on each `dataset@name`, never `-r`; Protect passes over a target that has the tag
 * already, Unprotect one without it. One audit entry.
 */
export async function setProtection(
  env: SnapshotEnv,
  pool: ImportedPool,
  request: SnapshotNamesBody,
  protect: boolean,
): Promise<ActionResult[]> {
  const targets = await resolveTargets(env, pool, request, { confirm: true });
  const audit = protect
    ? ({ action: "snapshot-protect", done: "protected" } as const)
    : ({ action: "snapshot-unprotect", done: "unprotected" } as const);
  return eachTarget(env, pool, targets, audit, async ({ dataset, name, snapshot }) => {
    if (snapshot === undefined) return { dataset, name, ok: false, message: NOT_FOUND.message };
    if ((await hasNotLostHold(env.helper, snapshot)) === protect) {
      return { dataset, name, ok: true, message: protect ? "already protected" : "was not protected" };
    }
    await env.helper.call(protect ? "zfs.hold" : "zfs.release", { dataset, name });
    return { dataset, name, ok: true, message: null };
  });
}
