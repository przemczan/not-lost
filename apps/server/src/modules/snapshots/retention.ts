import {
  MAX_DESTROY_NAMES,
  retentionPolicySchema,
  snapshotKindOf,
  type PreviewRetentionBody,
  type PrunedSnapshot,
  type RetentionPolicy,
  type RetentionPreview,
  type RetentionSettings,
  type RetentionSource,
} from "@notlost/contracts";
import { getPoolRetention, listDatasetRetention, saveDatasetRetention, savePoolRetention } from "@notlost/core";
import type { ImportedPool, DatasetSnapshot, SnapshotEnv } from "./env.ts";
import { fullNameOf, isWithin, readPoolDatasets, readPoolSnapshots, type PoolDataset, type PoolSnapshot } from "./listing.ts";
import { selectPrune } from "./prune-rule.ts";
import { SnapshotError } from "./types.ts";

/** The Pool's policy and the datasets' own, by path below the pool, as stored (snapshots 0006). */
export interface RetentionPolicies {
  readonly pool: RetentionPolicy;
  readonly own: ReadonlyMap<string, RetentionPolicy>;
}

/** The policy a dataset is pruned by, and where it comes from (snapshots 0005). */
export interface EffectivePolicy {
  readonly policy: RetentionPolicy;
  readonly source: RetentionSource;
  /** The path below the pool of the dataset whose own policy it is; null for the Pool's. */
  readonly fromPath: string | null;
}

/** A dataset's path below the pool, `""` for the root dataset. */
export const pathOf = (dataset: string, pool: string): string => (dataset === pool ? "" : dataset.slice(pool.length + 1));

/** A path below the pool as a full ZFS name. */
export const datasetOf = (path: string, pool: string): string => (path === "" ? pool : `${pool}/${path}`);

export function readPolicies(env: SnapshotEnv, poolId: string): RetentionPolicies {
  const pool = getPoolRetention(env.db, poolId);
  if (pool === null) throw new SnapshotError("not-found", "There is no such pool.");
  return { pool, own: new Map(listDatasetRetention(env.db, poolId).map((row) => [row.datasetPath, row.policy])) };
}

/** The Pool's policy goes out as `disk`, the contract's name for it. */
export function readRetentionSettings(env: SnapshotEnv, poolId: string): RetentionSettings {
  const { pool, own } = readPolicies(env, poolId);
  return { disk: pool, datasets: [...own].map(([path, policy]) => ({ path, policy })) };
}

/**
 * A dataset's effective policy: its own, else its nearest parent's own, else the Pool's, each inherited whole. Only an
 * existing dataset's parents are looked at, so a stored policy of a dataset that no longer exists is never used.
 */
export function effectivePolicy(policies: RetentionPolicies, path: string): EffectivePolicy {
  const parts = path === "" ? [] : path.split("/");
  for (let length = parts.length; length > 0; length--) {
    const candidate = parts.slice(0, length).join("/");
    const policy = policies.own.get(candidate);
    if (policy !== undefined) return { policy, source: candidate === path ? "own" : "parent", fromPath: candidate };
  }
  return { policy: policies.pool, source: "pool", fromPath: null };
}

/** The route checked it already; a caller that skipped the route gets the same rule. */
const checkedPolicy = (policy: RetentionPolicy): RetentionPolicy =>
  retentionPolicySchema.parse({ days: policy.days, weeks: policy.weeks, months: policy.months, years: policy.years });

const lowers = (before: RetentionPolicy, after: RetentionPolicy): boolean =>
  after.days < before.days || after.weeks < before.weeks || after.months < before.months || after.years < before.years;

/** Lowering a count is the only way to lose history without a click, so it is confirmed first (snapshots 0002, 0005). */
function confirmLowering(before: RetentionPolicy, after: RetentionPolicy, options: { readonly confirmLowering?: boolean }): void {
  if (lowers(before, after) && options.confirmLowering !== true) {
    throw new SnapshotError("confirmation-required", "A lower count removes snapshots at the next prune. Confirm it first.");
  }
}

/** The Pool's policy, which is the root dataset's effective one; works while the Pool is not imported. */
export function writePoolRetention(
  env: SnapshotEnv,
  poolId: string,
  policy: RetentionPolicy,
  options: { readonly confirmLowering?: boolean },
): RetentionSettings {
  const current = readPolicies(env, poolId);
  const checked = checkedPolicy(policy);
  confirmLowering(current.pool, checked, options);
  savePoolRetention(env.db, poolId, checked);
  return readRetentionSettings(env, poolId);
}

/** The dataset's path below the pool, refusing one the pool doesn't have. */
export function existingPath(datasets: readonly PoolDataset[], pool: string, dataset: string): string {
  if (!datasets.some((candidate) => candidate.name === dataset)) {
    throw new SnapshotError("dataset-not-found", `The pool has no dataset ${dataset}.`);
  }
  return pathOf(dataset, pool);
}

/** The policies as they would be with `path`'s own policy set, or removed with null; the root's is the Pool's. */
function withOwn(policies: RetentionPolicies, path: string, policy: RetentionPolicy | null): RetentionPolicies {
  if (path === "") {
    if (policy === null) throw new SnapshotError("root-dataset", "The root dataset has no parent. Edit the disk's policy instead.");
    return { pool: policy, own: policies.own };
  }
  const own = new Map(policies.own);
  if (policy === null) own.delete(path);
  else own.set(path, policy);
  return { pool: policies.pool, own };
}

/**
 * A dataset's own policy, or null for its parent's; needs the pool, since the dataset must exist. Compares the
 * dataset's effective policy before and after. The caller holds the Pool's mutex.
 */
export async function writeDatasetRetention(
  env: SnapshotEnv,
  pool: ImportedPool,
  dataset: string,
  policy: RetentionPolicy | null,
  options: { readonly confirmLowering?: boolean },
): Promise<RetentionSettings> {
  const path = existingPath(await readPoolDatasets(env.helper, pool.pool), pool.pool, dataset);
  if (path === "") throw new SnapshotError("root-dataset", "The root dataset has no policy of its own. Edit the disk's policy instead.");
  const checked = policy === null ? null : checkedPolicy(policy);
  const current = readPolicies(env, pool.poolId);
  const after = withOwn(current, path, checked);
  confirmLowering(effectivePolicy(current, path).policy, effectivePolicy(after, path).policy, options);
  saveDatasetRetention(env.db, pool.poolId, path, checked, env.clock().toISOString());
  return readRetentionSettings(env, pool.poolId);
}

/** A `dataset@name` a prune would destroy, with what the preview and the log show of it. */
export interface PruneTarget extends DatasetSnapshot {
  readonly snapshot: PoolSnapshot;
}

/**
 * What a prune of these datasets would destroy under `policies`, oldest first: per dataset, its own automatic
 * snapshots without a hold, by its effective policy, skipping the ones being viewed.
 */
export function selectPruneTargets(
  snapshots: readonly PoolSnapshot[],
  datasets: readonly string[],
  pool: string,
  policies: RetentionPolicies,
  viewed: ReadonlySet<string>,
): { readonly destroy: PruneTarget[]; readonly skippedViewed: string[] } {
  const destroy: PruneTarget[] = [];
  const skippedViewed: string[] = [];
  for (const dataset of datasets) {
    const own = snapshots.filter((snapshot) => snapshot.dataset === dataset);
    const byName = new Map(own.map((snapshot) => [snapshot.name, snapshot]));
    const candidates = own.map((snapshot) => ({
      name: snapshot.name,
      kind: snapshotKindOf(snapshot.name),
      createdAt: new Date(snapshot.createdAtEpochSeconds * 1000),
      held: snapshot.holdCount > 0,
    }));
    const viewedHere = new Set(own.filter((snapshot) => viewed.has(fullNameOf(snapshot))).map((snapshot) => snapshot.name));
    const selection = selectPrune(candidates, effectivePolicy(policies, pathOf(dataset, pool)).policy, viewedHere);
    for (const name of selection.destroy) {
      const snapshot = byName.get(name);
      if (snapshot !== undefined) destroy.push({ dataset, name, snapshot });
    }
    for (const name of selection.skippedViewed) skippedViewed.push(fullNameOf({ dataset, name }));
  }
  destroy.sort((a, b) => a.snapshot.createdAtEpochSeconds - b.snapshot.createdAtEpochSeconds);
  return { destroy, skippedViewed };
}

/** The real space freed by destroying all of them together: one dry run per 500, each combined per dataset. */
export async function reclaimBytesOf(env: SnapshotEnv, targets: readonly DatasetSnapshot[]): Promise<number> {
  let total = 0;
  for (let start = 0; start < targets.length; start += MAX_DESTROY_NAMES) {
    const chunk = targets.slice(start, start + MAX_DESTROY_NAMES).map(({ dataset, name }) => ({ dataset, name }));
    total += (await env.helper.call("zfs.destroySnapshots", { targets: chunk, dryRun: true })).totalReclaimBytes ?? 0;
  }
  return total;
}

/**
 * What the next prune would remove if the edited dataset's own policy (the Pool's without one) were `policy`: in that
 * dataset and in each one below it that would inherit it. The caller holds the Pool's mutex.
 */
export async function previewRetention(env: SnapshotEnv, pool: ImportedPool, body: PreviewRetentionBody): Promise<RetentionPreview> {
  const datasets = await readPoolDatasets(env.helper, pool.pool);
  const path = body.dataset === undefined ? "" : existingPath(datasets, pool.pool, body.dataset);
  const after = withOwn(readPolicies(env, pool.poolId), path, body.policy === null ? null : checkedPolicy(body.policy));
  const edited = datasetOf(path, pool.pool);
  const from = effectivePolicy(after, path).fromPath;
  const inheriting = datasets
    .map((dataset) => dataset.name)
    .filter((dataset) => isWithin(dataset, edited) && effectivePolicy(after, pathOf(dataset, pool.pool)).fromPath === from);
  const snapshots = await readPoolSnapshots(env.helper, pool.pool);
  const { destroy } = selectPruneTargets(snapshots, inheriting, pool.pool, after, env.viewed(pool.poolId));
  if (destroy.length === 0) return { available: true, wouldRemove: [], reclaimBytes: 0 };
  const wouldRemove = destroy.map(({ dataset, name, snapshot }): PrunedSnapshot => ({
    dataset,
    name,
    label: snapshot.label,
    createdAt: new Date(snapshot.createdAtEpochSeconds * 1000).toISOString(),
    usedBytes: snapshot.usedBytes,
  }));
  return { available: true, wouldRemove, reclaimBytes: await reclaimBytesOf(env, destroy) };
}
