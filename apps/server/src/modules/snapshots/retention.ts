import { MAX_DESTROY_NAMES, retentionPolicySchema, type RetentionPolicy, type RetentionPreview } from "@notlost/contracts";
import { getRetention, saveRetention } from "@notlost/core";
import type { SnapshotEnv, Target } from "./env.ts";
import { readSnapshots } from "./listing.ts";
import { selectPrune } from "./prune-rule.ts";
import { SnapshotError } from "./types.ts";

export function readRetention(env: SnapshotEnv, diskId: string): RetentionPolicy {
  const stored = getRetention(env.db, diskId);
  if (stored === null) throw new SnapshotError("not-found", "There is no such disk.");
  return { days: stored.days, weeks: stored.weeks, months: stored.months };
}

/** Lowering a count is the only way to lose history without a click, so it is confirmed first (snapshots 0002). */
export function writeRetention(
  env: SnapshotEnv,
  diskId: string,
  policy: RetentionPolicy,
  options: { readonly confirmLowering?: boolean },
): RetentionPolicy {
  const current = readRetention(env, diskId);
  // The route checked it already; a caller that skipped the route gets the same rule.
  const checked = retentionPolicySchema.parse({ days: policy.days, weeks: policy.weeks, months: policy.months });
  const lowers = checked.days < current.days || checked.weeks < current.weeks || checked.months < current.months;
  if (lowers && options.confirmLowering !== true) {
    throw new SnapshotError("confirmation-required", "A lower count removes snapshots at the next prune. Confirm it first.");
  }
  saveRetention(env.db, diskId, checked);
  return checked;
}

/** What the next prune would remove under the policy, and the space it would free; the caller holds the disk's mutex. */
export async function previewRetention(env: SnapshotEnv, target: Target, policy: RetentionPolicy): Promise<RetentionPreview> {
  const groups = await readSnapshots(env.helper, target.pool);
  const { destroy } = selectPrune(groups, policy, env.clock(), env.viewed(target.diskId));
  if (destroy.length === 0) return { available: true, wouldRemove: [], reclaimBytes: 0 };
  const byName = new Map(groups.map((group) => [group.name, group]));
  const wouldRemove = destroy.flatMap((name) => {
    const group = byName.get(name);
    return group === undefined ? [] : [{ name, label: group.label, createdAt: group.createdAt.toISOString(), usedBytes: group.usedBytes }];
  });
  let reclaimBytes = 0;
  // The helper takes at most MAX_DESTROY_NAMES per call; past that the total is the sum of the parts.
  for (let start = 0; start < destroy.length; start += MAX_DESTROY_NAMES) {
    const names = destroy.slice(start, start + MAX_DESTROY_NAMES);
    const plan = await env.helper.call("zfs.destroySnapshots", { pool: target.pool, names, dryRun: true });
    reclaimBytes += plan.totalReclaimBytes ?? 0;
  }
  return { available: true, wouldRemove, reclaimBytes };
}
