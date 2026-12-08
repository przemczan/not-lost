import type { PoolSummary, RunSummary } from "@notlost/contracts";
import { Card, ProgressBar } from "@notlost/design-system";
import { Link } from "react-router";
import { poolPath, scanTitles } from "../pools/index.ts";
import { diskPath, RunProgress, runPath, RunStatusBadge } from "../sync/index.ts";
import { formatTime } from "../ui/index.ts";
import type { OverviewDiskQueue } from "./disk-queues.ts";

function RunningRun({ run }: { readonly run: RunSummary }) {
  return (
    <div className="flex flex-col gap-3">
      <span className="inline-flex flex-wrap items-center gap-2">
        <Link to={runPath(run.id)} className="type-label text-fg-1 hover:underline">
          {run.jobName}
        </Link>
        <RunStatusBadge run={run} showNew={false} />
      </span>
      <RunProgress run={run} />
    </div>
  );
}

function NextInQueue({ queue }: { readonly queue: OverviewDiskQueue }) {
  const label = `Next in queue on ${queue.diskLabel}`;
  return (
    <div className="flex flex-col gap-1.5">
      <h4 className="m-0 type-label text-fg-2">Next in queue</h4>
      {queue.queued.length === 0 ? (
        <p className="m-0 type-body-sm text-fg-3">Nothing else is queued.</p>
      ) : (
        <ol aria-label={label} className="m-0 flex list-none flex-col gap-1 p-0">
          {queue.queued.map((run, index) => (
            <li key={run.id} className="inline-flex flex-wrap items-center gap-2 type-body text-fg-2">
              <span className="type-mono text-fg-3">{index + 1}.</span>
              <Link to={runPath(run.id)} className="hover:underline">
                {run.jobName}
              </Link>
              <span className="type-caption text-fg-3">queued {formatTime(run.queuedAt)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function DiskBlock({ queue }: { readonly queue: OverviewDiskQueue }) {
  return (
    <section aria-label={`Running on ${queue.diskLabel}`} className="flex flex-col gap-3">
      <h3 className="m-0 type-label text-fg-1">
        <Link to={diskPath(queue.diskId)} className="hover:underline">
          {queue.diskLabel}
        </Link>
      </h3>
      {queue.running === null ? <p className="m-0 type-body-sm text-fg-3">Waiting to start.</p> : <RunningRun run={queue.running} />}
      <NextInQueue queue={queue} />
    </section>
  );
}

/** A Pool that is scrubbing or resilvering, with its progress from the disk event stream. */
function ScanBlock({ pool }: { readonly pool: PoolSummary }) {
  if (pool.scan === null) return null;
  const title = scanTitles[pool.scan.kind];
  const percent = Math.round(pool.scan.progress * 100);
  return (
    <section aria-label={`${title} ${pool.name}`} className="flex flex-col gap-3">
      <h3 className="m-0 inline-flex flex-wrap items-center gap-2 type-label text-fg-1">
        <Link to={poolPath(pool.id)} className="type-mono hover:underline">
          {pool.name}
        </Link>
        <span className="type-body-sm text-fg-2">{title}</span>
      </h3>
      <ProgressBar label={`${title} ${pool.name}`} value={percent} valueText={`${percent}%`} />
    </section>
  );
}

/** Every Pool on the Disks that is scrubbing or resilvering now, each once (a Mirror sits on two Disks). */
export function scanningPools(disks: readonly { pools: readonly PoolSummary[] }[]): PoolSummary[] {
  const pools = new Map<string, PoolSummary>();
  for (const pool of disks.flatMap((disk) => disk.pools)) if (pool.scan !== null && !pools.has(pool.id)) pools.set(pool.id, pool);
  return [...pools.values()];
}

export interface RunningNowProps {
  readonly queues: readonly OverviewDiskQueue[];
  /** The Pools scrubbing or resilvering now. */
  readonly scans?: readonly PoolSummary[];
}

/**
 * One block per disk with a queued or running run: the run in progress with the Run screen's live progress, then its
 * queue; then one per Pool that is scrubbing or resilvering, with its progress.
 */
export function RunningNow({ queues, scans = [] }: RunningNowProps) {
  return (
    <Card title="Running now">
      {queues.length === 0 && scans.length === 0 ? (
        <p className="m-0 type-body text-fg-3">Nothing is running.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {queues.map((queue) => (
            <DiskBlock key={queue.diskId} queue={queue} />
          ))}
          {scans.map((pool) => (
            <ScanBlock key={pool.id} pool={pool} />
          ))}
        </div>
      )}
    </Card>
  );
}
