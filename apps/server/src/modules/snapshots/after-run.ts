import { MAX_DESTROY_NAMES, type ActionResult, type RunWarning, type SnapshotWarningCode } from "@notlost/contracts";
import type { AfterRunContext, AfterRunHook } from "../sync/index.ts";
import { auditResults, destroyOne, type ImportedPool, type SnapshotEnv } from "./env.ts";
import { messageOf } from "./errors.ts";
import { fullNameOf, isWithin, readPoolDatasets, readPoolSnapshots, snapshotName, type PoolSnapshot } from "./listing.ts";
import { readPolicies, selectPruneTargets } from "./retention.ts";
import { resolveJobTarget, type SnapshotTarget } from "./target.ts";

const warning = (code: SnapshotWarningCode, message: string): RunWarning => ({ code, message });

const plural = (count: number): string => (count === 1 ? "1 snapshot" : `${count} snapshots`);

/**
 * The automatic snapshot of the run's snapshot target after a succeeded run, then the prune of that target's datasets
 * (snapshots 0001, 0002, 0005). A failure is the run's warning, never its failure; a failed snapshot is not followed by
 * a prune. A run with automatic snapshots off takes and prunes nothing (snapshots 0007).
 */
export function createSnapshotHook(env: SnapshotEnv): AfterRunHook {
  return async (context) => {
    if (context.run.settings?.automaticSnapshots === false) {
      context.log("info", "No snapshot was taken: automatic snapshots are off for this job.");
      return undefined;
    }
    const { poolId, poolName: pool } = context.pool;
    if (context.signal.aborted) return { warning: warning("snapshot-cancelled", "No snapshot was taken: the run was cancelled first.") };
    context.step("snapshot");
    const name = snapshotName("auto", env.clock());
    let target: SnapshotTarget | null;
    try {
      target = await env.mutex.run(poolId, async () => {
        const found = await jobTarget(env, pool, context);
        if (found !== null) await env.helper.call("zfs.snapshot", { dataset: found.dataset, name });
        return found;
      });
    } catch (error) {
      return { warning: warning("snapshot-failed", `The snapshot ${name} failed: ${messageOf(error)}`) };
    }
    if (target === null) {
      return { warning: warning("snapshot-failed", "No snapshot was taken: no mounted dataset of the pool holds the job's destination.") };
    }
    const snapshot = { dataset: target.dataset, name };
    context.log("info", `Took snapshot ${fullNameOf(snapshot)} and of the datasets below it.`);
    if (context.signal.aborted) {
      return { snapshot, warning: warning("prune-cancelled", "Old snapshots were not pruned: the run was cancelled.") };
    }
    context.step("pruning");
    const pruned = await prune(env, { poolId, pool }, target, name, context);
    return pruned === undefined ? { snapshot } : { snapshot, warning: pruned };
  };
}

/** The run's target, from `zfs list` of the pool now, after the copy; null without a destination or a holder. */
async function jobTarget(env: SnapshotEnv, pool: string, context: AfterRunContext): Promise<SnapshotTarget | null> {
  const destination = context.run.settings?.destinationPath;
  if (destination === undefined) return null;
  return resolveJobTarget(await readPoolDatasets(env.helper, pool), pool, destination);
}

const CLOCK_SKEW_TOLERANCE_MS = 60 * 60_000;

/**
 * A snapshot of the pool made well after `now`. With a clock set back, such as a NAS booting at 2000-01-01 before its
 * time sync, the snapshot just taken would be dated before every other one, so a prune would destroy it first.
 */
function madeAfter(snapshots: readonly PoolSnapshot[], now: Date): PoolSnapshot | undefined {
  const limit = now.getTime() + CLOCK_SKEW_TOLERANCE_MS;
  return snapshots.find((snapshot) => snapshot.createdAtEpochSeconds * 1000 > limit);
}

/**
 * Destroys what each dataset of the target's effective policy drops, after a dry run, one `dataset@name` per helper
 * call, oldest first and at most 500; one audit entry.
 */
async function prune(
  env: SnapshotEnv,
  pool: ImportedPool,
  target: SnapshotTarget,
  taken: string,
  context: AfterRunContext,
): Promise<RunWarning | undefined> {
  try {
    const policies = readPolicies(env, pool.poolId);
    return await env.mutex.run(pool.poolId, async () => {
      const snapshots = await readPoolSnapshots(env.helper, pool.pool);
      const now = env.clock();
      const ahead = madeAfter(snapshots, now);
      if (ahead !== undefined) {
        const message = `Old snapshots were not pruned: ${fullNameOf(ahead)} was made after the server's time, so its clock may be wrong.`;
        context.log("error", message);
        return warning("prune-failed", message);
      }
      // Every dataset that has just been given the snapshot, and no other.
      const datasets = snapshots
        .filter((snapshot) => snapshot.name === taken && isWithin(snapshot.dataset, target.dataset))
        .map((snapshot) => snapshot.dataset);
      const selection = selectPruneTargets(snapshots, datasets, pool.pool, policies, env.viewed(pool.poolId));
      if (selection.skippedViewed.length > 0) {
        context.log("info", `Kept until the next prune, being viewed: ${selection.skippedViewed.join(", ")}.`);
      }
      if (selection.destroy.length === 0) {
        context.log("info", "No snapshot to prune.");
        return undefined;
      }
      // Oldest first: past the limit, the newer ones wait for the next prune.
      const targets = selection.destroy.slice(0, MAX_DESTROY_NAMES).map(({ dataset, name }) => ({ dataset, name }));
      const plan = await env.helper.call("zfs.destroySnapshots", { targets, dryRun: true });
      context.log(
        "info",
        `Pruning ${plural(targets.length)}, freeing ${plan.totalReclaimBytes ?? 0} bytes: ${targets.map(fullNameOf).join(", ")}.`,
      );
      const results: ActionResult[] = [];
      let cancelled = false;
      for (const planned of plan.results) {
        if (!planned.ok) {
          results.push({ dataset: planned.dataset, name: planned.name, ok: false, message: planned.message ?? "ZFS refused it." });
          context.log("error", `${fullNameOf(planned)} cannot be removed: ${planned.message ?? "ZFS refused it."}`);
          continue;
        }
        if (context.signal.aborted) {
          cancelled = true;
          break;
        }
        const result = await destroyOne(env.helper, planned).catch((error: unknown): ActionResult => ({
          dataset: planned.dataset,
          name: planned.name,
          ok: false,
          message: messageOf(error),
        }));
        results.push(result);
        context.log(
          result.ok ? "info" : "error",
          result.ok ? `Removed ${fullNameOf(result)}.` : `${fullNameOf(result)} was not removed: ${result.message ?? ""}`,
        );
      }
      if (results.length > 0) auditResults(env, pool, { action: "snapshot-prune", done: "removed", results });
      const failed = results.filter((result) => !result.ok);
      const first = failed[0];
      if (first !== undefined) {
        return warning("prune-failed", `${plural(failed.length)} could not be pruned. ${fullNameOf(first)}: ${first.message ?? ""}`);
      }
      return cancelled ? warning("prune-cancelled", "Pruning stopped: the run was cancelled.") : undefined;
    });
  } catch (error) {
    return warning("prune-failed", `Pruning failed: ${messageOf(error)}`);
  }
}
