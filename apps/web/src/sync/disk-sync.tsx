import { UPCOMING_RUNS_MAX_LIMIT, type DiskQueue, type RunSummary } from "@notlost/contracts";
import { Button, Card, DataTable, EmptyState, type DataTableColumn } from "@notlost/design-system";
import { Link, useNavigate } from "react-router";
import { formatTime, MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { CancelRunButton } from "./cancel-run.tsx";
import { jobColumnsFor, LastRunCell, NEW_JOB_PATH } from "./jobs-page.tsx";
import { RunJobName, RunLinkCell } from "./run-cells.tsx";
import { runPath } from "./run-now-dialog.tsx";
import { RunProgress } from "./run-progress.tsx";
import { RunStatusBadge } from "./run-status-badge.tsx";
import { ScheduleTimeline } from "./schedule-timeline.tsx";
import { useDiskQueue, useJobs, useRuns, useUpcomingRuns } from "./sync-queries.ts";

/** How many runs Disk › Overview shows under Recent runs. */
export const RECENT_RUNS = 5;

/** The runs of one Pool, else of one Disk. */
function scopeOf(diskId: string | undefined, poolId: string | undefined): { diskId?: string; poolId?: string } {
  if (poolId !== undefined) return { poolId };
  return diskId === undefined ? {} : { diskId };
}

const cancelLabel = (run: RunSummary) => `Cancel run of ${run.jobName}`;

function RunningRun({ run }: { readonly run: RunSummary }) {
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2">
          <Link to={runPath(run.id)} className="type-label text-fg-1 hover:underline">
            {run.jobName}
          </Link>
          <RunStatusBadge run={run} showNew={false} />
        </span>
        <CancelRunButton run={run} size="sm" label={cancelLabel(run)} />
      </div>
      <RunProgress run={run} />
    </div>
  );
}

/**
 * Disk › Overview's Queue: the run in progress with its progress, then the queued runs in the order they run. With
 * `poolId`, Pool › Overview's: the runs of that Pool alone, from the queue of one of its Disks.
 */
export function DiskQueueCard({ diskId, poolId }: { readonly diskId: string; readonly poolId?: string }) {
  const queue = useDiskQueue(diskId);
  const ofPool = (run: RunSummary) => poolId === undefined || run.poolId === poolId;
  const data =
    queue.data === undefined
      ? undefined
      : {
          running: queue.data.running !== null && ofPool(queue.data.running) ? queue.data.running : null,
          queued: queue.data.queued.filter(ofPool),
        };
  return (
    <Card title="Queue">
      {queue.isPending && <p className="m-0 type-body text-fg-2">Loading the queue…</p>}
      {queue.isError && data === undefined && (
        <PageError title="Couldn't load the queue" error={queue.error} onRetry={() => void queue.refetch()} />
      )}
      {data !== undefined &&
        (data.running === null && data.queued.length === 0 ? (
          <p className="m-0 type-body text-fg-3">Nothing is queued or running.</p>
        ) : (
          <div className="flex flex-col gap-4">
            {data.running !== null && <RunningRun run={data.running} />}
            {data.queued.length > 0 && (
              <ol aria-label="Queued runs" className="m-0 flex list-none flex-col gap-2 p-0">
                {data.queued.map((run, index) => (
                  <li key={run.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 type-body text-fg-2">
                      <span className="type-mono text-fg-3">{index + 1}.</span>
                      <Link to={runPath(run.id)} className="type-label text-fg-1 hover:underline">
                        {run.jobName}
                      </Link>
                      <span className="type-caption text-fg-3">queued {formatTime(run.queuedAt)}</span>
                    </span>
                    <CancelRunButton run={run} size="sm" label={cancelLabel(run)} />
                  </li>
                ))}
              </ol>
            )}
          </div>
        ))}
    </Card>
  );
}

const recentColumns: DataTableColumn<RunSummary>[] = [
  { key: "run", header: "Run", render: (run) => <RunLinkCell run={run} /> },
  { key: "job", header: "Job", render: (run) => <RunJobName run={run} /> },
  { key: "status", header: "Status", render: (run) => <RunStatusBadge run={run} /> },
];

/** Disk › Overview's Recent runs: the newest runs to the disk, or with `poolId` to the Pool, with the New badge of a notice. */
export function DiskRecentRuns({ diskId, poolId }: { readonly diskId?: string; readonly poolId?: string }) {
  const runs = useRuns(scopeOf(diskId, poolId));
  const data = runs.data;
  const recent = data?.runs.slice(0, RECENT_RUNS) ?? [];
  return (
    <Card title="Recent runs" padding={recent.length > 0 ? "none" : "md"}>
      {runs.isPending && <p className="m-0 type-body text-fg-2">Loading runs…</p>}
      {runs.isError && data === undefined && (
        <PageError title="Couldn't load the runs" error={runs.error} onRetry={() => void runs.refetch()} />
      )}
      {data !== undefined &&
        (recent.length === 0 ? (
          <p className="m-0 type-body text-fg-3">{poolId === undefined ? "No runs to this disk yet." : "No runs to this pool yet."}</p>
        ) : (
          <DataTable columns={recentColumns} rows={recent} rowKey="id" density="compact" caption="Recent runs" />
        ))}
    </Card>
  );
}

/** A disk's queue in short: the run in progress and how many wait, or "Empty". */
export function DiskQueueSummary({ queue }: { readonly queue: DiskQueue }) {
  if (queue.running === null && queue.queued.length === 0) return "Empty";
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {queue.running !== null && <RunStatusBadge run={queue.running} showNew={false} />}
      {queue.queued.length > 0 && <span className="type-body-sm text-fg-2">{queue.queued.length} queued</span>}
    </span>
  );
}

/** Disks' Queue column. */
export function DiskQueueCell({ diskId }: { readonly diskId: string }) {
  const queue = useDiskQueue(diskId).data;
  return queue === undefined ? MISSING_VALUE : <DiskQueueSummary queue={queue} />;
}

/**
 * Disks' Last run column: the newest run to the disk that ended. It reads the disk's first page of runs, the same
 * query (and cache entry) as Recent runs on Disk › Overview: a disk has few active runs, so its newest ended one is on it.
 */
export function DiskLastRunCell({ diskId }: { readonly diskId: string }) {
  const page = useRuns({ diskId }).data;
  if (page === undefined) return MISSING_VALUE;
  return <LastRunCell job={{ lastRun: page.runs.find((run) => run.endedAt !== null) ?? null }} />;
}

/**
 * Disks' Next run column: the soonest scheduled run to the disk. Every row reads the same query of every disk's next
 * runs, so the table asks once.
 */
export function DiskNextRunCell({ diskId }: { readonly diskId: string }) {
  const upcoming = useUpcomingRuns({ limit: UPCOMING_RUNS_MAX_LIMIT }).data;
  return formatTime(upcoming?.runs.find((run) => run.diskIds.includes(diskId))?.at);
}

/** Disk › Overview's Next run: the soonest scheduled run of the disk's jobs, or with `poolId` of the Pool's. */
export function DiskNextRun({ diskId, poolId }: { readonly diskId?: string; readonly poolId?: string }) {
  const upcoming = useUpcomingRuns({ ...scopeOf(diskId, poolId), limit: 1 }).data;
  return formatTime(upcoming?.runs[0]?.at);
}

/**
 * Pool › Sync jobs: the pool's Schedule and the jobs that copy to it, with the row actions of Sync jobs. `runBlocked`
 * says why Run now is disabled, such as a Pool open read-only (devices 0012).
 */
export function PoolJobs({ poolId, runBlocked = null }: { readonly poolId: string; readonly runBlocked?: string | null }) {
  const navigate = useNavigate();
  const jobs = useJobs({ poolId });
  const data = jobs.data;
  const create = () => void navigate(`${NEW_JOB_PATH}?poolId=${encodeURIComponent(poolId)}`);
  const createButton = <Button onClick={create}>New sync job</Button>;

  if (jobs.isPending) return <PageLoading label="Loading sync jobs…" />;
  if (data === undefined) {
    return <PageError title="Couldn't load the sync jobs" error={jobs.error} onRetry={() => void jobs.refetch()} />;
  }
  if (data.jobs.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="refresh-cw"
          title="No sync jobs to this pool yet"
          description="A sync job copies a share on your NAS to a folder in this pool. The jobs to a pool share its queue and run one at a time."
          action={createButton}
        />
      </Card>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <ScheduleTimeline poolId={poolId} defaultWindow="week" />
      <Card title="Sync jobs" subtitle="They share the pool's queue and run one at a time." actions={createButton} padding="none">
        <DataTable columns={jobColumnsFor(runBlocked)} rows={data.jobs} rowKey="id" caption="Sync jobs to this pool" />
      </Card>
    </div>
  );
}
