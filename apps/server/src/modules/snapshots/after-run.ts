import { DEFAULT_RETENTION, MAX_DESTROY_NAMES, type ActionResult, type RunWarning, type SnapshotWarningCode } from "@notlost/contracts";
import { getRetention } from "@notlost/core";
import type { AfterRunContext, AfterRunHook } from "../sync/index.ts";
import { auditResults, destroyOne, type SnapshotEnv, type Target } from "./env.ts";
import { messageOf } from "./errors.ts";
import { readSnapshots, snapshotName } from "./listing.ts";
import { selectPrune } from "./prune-rule.ts";

const warning = (code: SnapshotWarningCode, message: string): RunWarning => ({ code, message });

const plural = (count: number): string => (count === 1 ? "1 snapshot" : `${count} snapshots`);

/**
 * The automatic snapshot after a succeeded run, then the prune (snapshots 0001, 0002). A failure is the run's warning,
 * never its failure; a failed snapshot is not followed by a prune.
 */
export function createSnapshotHook(env: SnapshotEnv): AfterRunHook {
  return async (context) => {
    const { diskId, poolName: pool } = context.disk;
    if (context.signal.aborted) return { warning: warning("snapshot-cancelled", "No snapshot was taken: the run was cancelled first.") };
    context.step("snapshot");
    const name = snapshotName("auto", env.clock());
    try {
      await env.mutex.run(diskId, () => env.helper.call("zfs.snapshot", { pool, name }));
    } catch (error) {
      return { warning: warning("snapshot-failed", `The snapshot ${name} failed: ${messageOf(error)}`) };
    }
    context.log("info", `Took snapshot ${name}.`);
    if (context.signal.aborted) {
      return { snapshotName: name, warning: warning("prune-cancelled", "Old snapshots were not pruned: the run was cancelled.") };
    }
    context.step("pruning");
    const pruned = await prune(env, { diskId, pool }, context);
    return pruned === undefined ? { snapshotName: name } : { snapshotName: name, warning: pruned };
  };
}

/** Destroys what the policy drops, after a dry run, one snapshot at a time; one audit entry. */
async function prune(env: SnapshotEnv, target: Target, context: AfterRunContext): Promise<RunWarning | undefined> {
  const policy = getRetention(env.db, target.diskId) ?? DEFAULT_RETENTION;
  try {
    return await env.mutex.run(target.diskId, async () => {
      const groups = await readSnapshots(env.helper, target.pool);
      const selection = selectPrune(groups, policy, env.clock(), env.viewed(target.diskId));
      if (selection.skippedViewed.length > 0) {
        context.log("info", `Kept until the next prune, being viewed: ${selection.skippedViewed.join(", ")}.`);
      }
      if (selection.destroy.length === 0) {
        context.log("info", "No snapshot to prune.");
        return undefined;
      }
      // Oldest first: past the helper's limit, the newer ones wait for the next prune.
      const names = selection.destroy.slice(0, MAX_DESTROY_NAMES);
      const plan = await env.helper.call("zfs.destroySnapshots", { pool: target.pool, names, dryRun: true });
      context.log("info", `Pruning ${plural(names.length)}, freeing ${plan.totalReclaimBytes ?? 0} bytes: ${names.join(", ")}.`);
      const results: ActionResult[] = [];
      let cancelled = false;
      for (const planned of plan.results) {
        if (!planned.ok) {
          results.push({ name: planned.name, ok: false, message: planned.message ?? "ZFS refused it." });
          context.log("error", `${planned.name} cannot be removed: ${planned.message ?? "ZFS refused it."}`);
          continue;
        }
        if (context.signal.aborted) {
          cancelled = true;
          break;
        }
        const result = await destroyOne(env.helper, target.pool, planned.name).catch((error: unknown): ActionResult => ({
          name: planned.name,
          ok: false,
          message: messageOf(error),
        }));
        results.push(result);
        context.log(
          result.ok ? "info" : "error",
          result.ok ? `Removed ${result.name}.` : `${result.name} was not removed: ${result.message ?? ""}`,
        );
      }
      if (results.length > 0) auditResults(env, target, { action: "snapshot-prune", done: "removed", results });
      const failed = results.filter((result) => !result.ok);
      const first = failed[0];
      if (first !== undefined) {
        return warning("prune-failed", `${plural(failed.length)} could not be pruned. ${first.name}: ${first.message ?? ""}`);
      }
      return cancelled ? warning("prune-cancelled", "Pruning stopped: the run was cancelled.") : undefined;
    });
  } catch (error) {
    return warning("prune-failed", `Pruning failed: ${messageOf(error)}`);
  }
}
