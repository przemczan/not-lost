import type { JobSummary } from "@notlost/contracts";
import { Badge, Button, Card, DataTable, EmptyState, PageHeader, Tooltip, type DataTableColumn } from "@notlost/design-system";
import { Link, useNavigate } from "react-router";
import { formatTime, MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { JobMenu, jobPath, useJobActions } from "./job-actions.tsx";
import { runPath } from "./run-now-dialog.tsx";
import { RunStatusBadge } from "./run-status-badge.tsx";
import { ScheduleTimeline } from "./schedule-timeline.tsx";
import { describeSchedule, shareSource } from "./sync-labels.ts";
import { useJobs } from "./sync-queries.ts";

export const NEW_JOB_PATH = "/jobs/new";

/** Run now, and the job's menu; with `runBlocked` (Pool › Sync jobs of a Pool open read-only) Run now is disabled with it. */
function JobRowActions({ job, runBlocked = null }: { readonly job: JobSummary; readonly runBlocked?: string | null }) {
  const actions = useJobActions(job);
  const runNow = (
    <Button
      variant="secondary"
      size="sm"
      aria-label={`Run ${job.name} now`}
      disabled={runBlocked !== null}
      onClick={() => actions.runNow()}
    >
      Run now
    </Button>
  );
  return (
    <span className="inline-flex items-center gap-1">
      {runBlocked === null ? runNow : <Tooltip content={runBlocked}>{runNow}</Tooltip>}
      <JobMenu job={job} items={actions.menuItems()} />
      {actions.dialogs}
    </span>
  );
}

/** The newest ended run, with its New badge, linking to it; an em dash before the first. */
export function LastRunCell({ job }: { readonly job: Pick<JobSummary, "lastRun"> }) {
  const run = job.lastRun;
  if (run === null) return MISSING_VALUE;
  return (
    <span className="flex flex-col items-start gap-0.5">
      <RunStatusBadge run={run} />
      <Link to={runPath(run.id)} className="type-caption text-fg-3 hover:underline">
        {formatTime(run.endedAt ?? run.queuedAt)}
      </Link>
    </span>
  );
}

/** Enabled or Disabled, and the run in progress. */
export function JobStatusCell({ job }: { readonly job: Pick<JobSummary, "enabled" | "activeRun"> }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <Badge tone={job.enabled ? "success" : "neutral"}>{job.enabled ? "Enabled" : "Disabled"}</Badge>
      {job.activeRun !== null && <RunStatusBadge run={job.activeRun} showNew={false} />}
    </span>
  );
}

/** The columns of a jobs table, Sync jobs' and Pool › Sync jobs', with Run now disabled with `runBlocked` when given. */
export const jobColumnsFor = (runBlocked: string | null = null): DataTableColumn<JobSummary>[] => [
  {
    key: "job",
    header: "Job",
    render: (job) => (
      <span className="flex flex-col">
        <Link to={jobPath(job.id)} className="type-label text-fg-1 hover:underline">
          {job.name}
        </Link>
        <span className="type-caption text-fg-3 font-mono">{shareSource(job)}</span>
      </span>
    ),
  },
  {
    key: "disk",
    header: "Disk",
    render: (job) => (
      <Link to={`/disks/${encodeURIComponent(job.diskIds[0] ?? "")}`} className="hover:underline">
        {job.diskLabel}
      </Link>
    ),
  },
  { key: "folder", header: "Folder", mono: true, render: (job) => job.destinationPath },
  { key: "schedule", header: "Schedule", muted: true, render: (job) => describeSchedule(job.schedule) },
  { key: "lastRun", header: "Last run", render: (job) => <LastRunCell job={job} /> },
  { key: "nextRun", header: "Next run", muted: true, render: (job) => formatTime(job.nextRunAt) },
  { key: "status", header: "Status", render: (job) => <JobStatusCell job={job} /> },
  {
    key: "actions",
    header: <span className="sr-only">Actions</span>,
    align: "right",
    render: (job) => <JobRowActions job={job} runBlocked={runBlocked} />,
  },
];

export const jobColumns = jobColumnsFor();

/** `/jobs`: every sync job, with its last run and the run in progress, live from the runs stream. */
export function JobsPage() {
  const navigate = useNavigate();
  const jobs = useJobs();
  const data = jobs.data;
  const create = () => void navigate(NEW_JOB_PATH);

  return (
    <>
      <PageHeader
        title="Sync jobs"
        description="What is copied to your disks, and when."
        actions={<Button onClick={create}>New sync job</Button>}
      />
      {jobs.isPending && <PageLoading label="Loading sync jobs…" />}
      {/* A failed refetch keeps the list it has: the runs stream or the polling brings it up to date again. */}
      {jobs.isError && data === undefined && (
        <PageError title="Couldn't load the sync jobs" error={jobs.error} onRetry={() => void jobs.refetch()} />
      )}
      {data !== undefined &&
        (data.jobs.length === 0 ? (
          <Card>
            <EmptyState
              icon="refresh-cw"
              title="No sync jobs yet"
              description="A sync job copies a share on your NAS to a folder on a disk."
              action={<Button onClick={create}>New sync job</Button>}
            />
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            <ScheduleTimeline defaultWindow="week" />
            <Card padding="none">
              <DataTable columns={jobColumns} rows={data.jobs} rowKey="id" caption="Sync jobs" />
            </Card>
          </div>
        ))}
    </>
  );
}
