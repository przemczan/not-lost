import type { RunSummary } from "@notlost/contracts";
import { Card } from "@notlost/design-system";
import { Link } from "react-router";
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

/** One block per disk with a queued or running run: the run in progress with the Run screen's live progress, then its queue. */
export function RunningNow({ queues }: { readonly queues: readonly OverviewDiskQueue[] }) {
  return (
    <Card title="Running now">
      {queues.length === 0 ? (
        <p className="m-0 type-body text-fg-3">Nothing is running.</p>
      ) : (
        <div className="flex flex-col gap-6">
          {queues.map((queue) => (
            <DiskBlock key={queue.diskId} queue={queue} />
          ))}
        </div>
      )}
    </Card>
  );
}
