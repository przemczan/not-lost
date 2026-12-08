import type { DiskProgress, PoolDetail } from "@notlost/contracts";
import { poolUrl, useAskingWrite, useDisksQuery, useDiskWrite, type WriteAsk } from "../disks/index.ts";

/**
 * The wake under way on one of the Pool's Disks, or null. Wake pool answers once the wake has started; the wake itself
 * goes on in the background as the Disk's progress, which the disk event stream keeps live.
 */
function useWakingProgress(pool: PoolDetail): DiskProgress | null {
  const disks = useDisksQuery().data?.disks ?? [];
  const memberDiskIds = new Set(pool.members.map((member) => member.diskId));
  const waking = disks.find((disk) => memberDiskIds.has(disk.id) && disk.state.progress?.kind === "waking");
  return waking?.state.progress ?? null;
}

/**
 * The Pool's actions, shared by its header and its Overview so each has one busy state and one error: Wake pool,
 * Sleep pool and Export pool (which ask first while browsing or scrubbing), Close and wake, and Start or Stop scrub.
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
  // Close and wake, for a Pool open read-only once its other Disk is found: the export, then the normal wake.
  const closeAndWake = useAskingWrite(
    (flags) => ({ url: poolUrl(pool.id, "/export"), body: flags }),
    known,
    () => wake.mutate(),
  );
  const scrub = useDiskWrite((action: "start" | "stop") => ({ url: poolUrl(pool.id, "/scrub"), body: { action } }));
  const wakingProgress = useWakingProgress(pool);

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
    closeAndWake,
    scrub,
    /** A member Disk's wake under way, for the Overview's progress panel; null when none wakes. */
    wakingProgress,
    /** Wake pool is sent or its Disk still wakes: every Wake pool button shows it loading until the wake ends. */
    waking: wake.isPending || wakingProgress !== null,
    runActive,
    resilvering,
    /** Open read-only (devices 0012): writes to it are disabled with `READ_ONLY_REASON`. */
    readOnly: pool.readOnly !== null,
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
