import type { LeaseBook } from "./leases.ts";
import { DiskError } from "./types.ts";

export interface PoolUseOptions {
  /** The caller ends the Pool's browse sessions first, so an open one is no refusal. */
  readonly endBrowsing?: boolean;
  /** Only a run refuses: an open browse session never does, as for a read-only change (devices 0009). */
  readonly runsOnly?: boolean;
  /** Whether the run holding a run lease counts, by its id; every run, queued or running, when left out. */
  readonly runCounts?: (runId: string) => boolean;
}

/**
 * The one check of a run or a browse session using the Pool, for what must not happen under them: a manual sleep or
 * export (devices 0007), and a dataset rename or destroy (devices 0008). Throws `DiskError("run-active")`, then
 * `DiskError("browse-open")` unless the caller ends browsing.
 */
export function checkPoolUse(leases: Pick<LeaseBook, "holders">, poolId: string, options: PoolUseOptions = {}): void {
  const runs = leases.holders(poolId, "run");
  const counts = options.runCounts;
  if (counts === undefined ? runs.length > 0 : runs.some((runId) => counts(runId))) {
    throw new DiskError("run-active", "A run is using this pool.");
  }
  if (options.runsOnly !== true && options.endBrowsing !== true && leases.holders(poolId, "browse").length > 0) {
    throw new DiskError("browse-open", "Someone is browsing this pool.");
  }
}
