import type { DiskQueue, RunSummary } from "@notlost/contracts";
import { useRuns } from "../sync/index.ts";

export interface OverviewDiskQueue extends DiskQueue {
  readonly diskId: string;
  readonly diskLabel: string;
}

/**
 * Each disk's queue from the active runs, which come newest queued first: the run in progress and the queued runs
 * in the order they run (oldest queued first), by disk in the order their oldest run was queued.
 */
export function queuesByDisk(activeRuns: readonly RunSummary[]): OverviewDiskQueue[] {
  const queues = new Map<string, { diskLabel: string; running: RunSummary | null; queued: RunSummary[] }>();
  for (const run of activeRuns.toReversed()) {
    const diskId = run.diskIds[0] ?? "";
    const queue = queues.get(diskId) ?? { diskLabel: run.diskLabel, running: null, queued: [] };
    if (run.status === "running") queue.running = run;
    else if (run.status === "queued") queue.queued.push(run);
    queues.set(diskId, queue);
  }
  return [...queues].map(([diskId, queue]) => ({ diskId, ...queue })).filter((queue) => queue.running !== null || queue.queued.length > 0);
}

/**
 * The queued and running runs of every disk: one query, kept live by the runs stream, which the Running now card and
 * every disk card read.
 */
export function useActiveRuns() {
  return useRuns({ filter: "active" });
}
