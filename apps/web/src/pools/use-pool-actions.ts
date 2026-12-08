import type { PoolDetail } from "@notlost/contracts";
import { poolUrl, useAskingWrite, useDiskWrite, type WriteAsk } from "../disks/index.ts";

/**
 * The Pool's actions, shared by its header and its Overview so each has one busy state and one error: Wake pool,
 * Sleep pool and Export pool (which ask first while browsing or scrubbing), and Start or Stop scrub.
 */
export function usePoolActions(pool: PoolDetail) {
  const runActive = pool.leases.some((lease) => lease.kind === "run");
  const resilvering = pool.scan?.kind === "resilver";
  const known: WriteAsk[] = [];
  if (pool.leases.some((lease) => lease.kind === "browse")) known.push("browse-open");
  if (pool.scan?.kind === "scrub") known.push("scrub-running");

  const wake = useDiskWrite(() => ({ url: poolUrl(pool.id, "/wake") }));
  const sleepPool = useAskingWrite((flags) => ({ url: poolUrl(pool.id, "/sleep"), body: flags }), known);
  const exportPool = useAskingWrite((flags) => ({ url: poolUrl(pool.id, "/export"), body: flags }), known);
  const scrub = useDiskWrite((action: "start" | "stop") => ({ url: poolUrl(pool.id, "/scrub"), body: { action } }));

  const problemCode = pool.problem?.code;
  const sleepReason = runActive
    ? "A run is queued or running, so the pool can't sleep."
    : resilvering
      ? "The pool is resilvering, so it can't sleep until that ends."
      : null;

  return {
    wake,
    sleepPool,
    exportPool,
    scrub,
    runActive,
    resilvering,
    /** Why Sleep pool and Export pool are disabled, or null. */
    sleepReason,
    /**
     * NotLost won't import a pool whose layout or disks it doesn't manage, nor a Mirror until its other disk is added.
     * A stale Mirror disk stays wakeable: the wake checks again once the other disk is connected.
     */
    wakeBlocked: problemCode === "unsupported-layout" || problemCode === "unknown-member" || problemCode === "pool-incomplete",
  };
}

export type PoolActions = ReturnType<typeof usePoolActions>;
