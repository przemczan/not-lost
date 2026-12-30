import type { JobDetail, RunSummary } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  DataTable,
  DescriptionList,
  EmptyState,
  PageHeader,
  type DataTableColumn,
} from "@notlost/design-system";
import { Link, useNavigate, useParams } from "react-router";
import { formatTime, MISSING_VALUE, NoticeAlert, PageError, PageLoading } from "../ui/index.ts";
import { JobMenu, jobPath, useJobActions } from "./job-actions.tsx";
import { runPath } from "./run-now-dialog.tsx";
import { RunProgress } from "./run-progress.tsx";
import { RunStatusBadge } from "./run-status-badge.tsx";
import { errorMessage } from "./sync-errors.ts";
import { describeSchedule, formatCopied, formatCount, formatDuration, runNotice, runTriggerLabels, shareSource } from "./sync-labels.ts";
import { useJob, useMarkRunSeen, useRuns } from "./sync-queries.ts";

function JobNotice({ run, onRunAgain }: { readonly run: RunSummary; readonly onRunAgain: () => void }) {
  const markSeen = useMarkRunSeen();
  const notice = runNotice(run);
  if (notice === null) return null;
  return (
    <>
      {markSeen.isError && (
        <Alert tone="danger" title="Couldn't mark the run seen">
          {errorMessage(markSeen.error)}
        </Alert>
      )}
      <NoticeAlert
        kind={notice.kind}
        title={notice.title}
        onMarkSeen={() => markSeen.mutate(run.id)}
        {...(notice.kind === "warning" ? {} : { onRunAgain })}
      >
        {notice.text}{" "}
        <Link to={runPath(run.id)} className="hover:underline">
          Open run
        </Link>
      </NoticeAlert>
    </>
  );
}

function ActiveRunCard({ run }: { readonly run: RunSummary }) {
  return (
    <Card
      title="Run in progress"
      actions={
        <Link to={runPath(run.id)} className="type-label hover:underline">
          Open run
        </Link>
      }
    >
      <div className="flex flex-col gap-3">
        <RunStatusBadge run={run} showNew={false} />
        <RunProgress run={run} />
      </div>
    </Card>
  );
}

const historyColumns: DataTableColumn<RunSummary>[] = [
  {
    key: "run",
    header: "Run",
    render: (run) => (
      <Link to={runPath(run.id)} className="type-label text-fg-1 hover:underline">
        {formatTime(run.queuedAt)}
      </Link>
    ),
  },
  { key: "status", header: "Status", render: (run) => <RunStatusBadge run={run} /> },
  { key: "trigger", header: "Trigger", muted: true, render: (run) => runTriggerLabels[run.trigger] },
  { key: "duration", header: "Duration", render: (run) => formatDuration(run.startedAt, run.endedAt) },
  { key: "copied", header: "Copied", render: (run) => formatCopied(run) },
  { key: "deleted", header: "Deleted", render: (run) => formatCount(run.filesDeleted, "file") },
];

function JobHistory({ jobId }: { readonly jobId: string }) {
  const runs = useRuns({ jobId });
  const data = runs.data;
  return (
    <Card title="History" padding={data !== undefined && data.runs.length > 0 ? "none" : "md"}>
      {runs.isPending && <p className="m-0 type-body text-fg-2">Loading runs…</p>}
      {runs.isError && data === undefined && (
        <PageError title="Couldn't load the runs" error={runs.error} onRetry={() => void runs.refetch()} />
      )}
      {data !== undefined &&
        (data.runs.length === 0 ? (
          <EmptyState compact icon="scroll-text" title="No runs yet" description="Run now starts the first one." />
        ) : (
          <DataTable columns={historyColumns} rows={data.runs} rowKey="id" density="compact" caption="Runs of this job" />
        ))}
    </Card>
  );
}

function nextRunText(job: Pick<JobDetail, "enabled" | "schedule" | "nextRunAt">): string {
  if (!job.enabled && job.schedule !== null) return "Not scheduled while disabled";
  return formatTime(job.nextRunAt);
}

function JobDetails({ job }: { readonly job: JobDetail }) {
  return (
    <Card title="Details">
      <DescriptionList
        layout="stacked"
        items={[
          { label: "Share", value: shareSource(job), mono: true },
          { label: "User name", value: job.username, mono: true },
          { label: "Disk", value: <Link to={`/disks/${encodeURIComponent(job.diskIds[0] ?? "")}`}>{job.diskLabel}</Link> },
          { label: "Folder", value: job.destinationPath, mono: true },
          { label: "Schedule", value: describeSchedule(job.schedule) },
          { label: "Next run", value: nextRunText(job) },
          { label: "Mirror", value: job.mirror ? "On: files gone from the share are deleted on the disk" : "Off" },
          { label: "Automatic snapshots", value: job.automaticSnapshots ? "On" : "Off" },
          { label: "Exclude patterns", value: job.excludes.length === 0 ? MISSING_VALUE : job.excludes.join("\n"), mono: true },
          { label: "Enabled", value: job.enabled ? "Yes" : "No" },
        ]}
      />
    </Card>
  );
}

function JobView({ job }: { readonly job: JobDetail }) {
  const navigate = useNavigate();
  const actions = useJobActions(job, { onDeleted: () => void navigate("/jobs") });
  return (
    <>
      <PageHeader
        title={job.name}
        meta={<Badge tone={job.enabled ? "success" : "neutral"}>{job.enabled ? "Enabled" : "Disabled"}</Badge>}
        description={`${shareSource(job)} to ${job.diskLabel} › ${job.destinationPath}`}
        actions={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => void navigate(jobPath(job.id, "/edit"))}>
              Edit
            </Button>
            <Button onClick={() => actions.runNow()}>Run now</Button>
            <JobMenu job={job} items={actions.menuItems({ edit: false })} />
          </div>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          {job.lastRun !== null && <JobNotice run={job.lastRun} onRunAgain={() => actions.runNow()} />}
          {!job.enabled && (
            <Alert tone="info" title="This job is disabled">
              It doesn't run on a schedule. Run now still starts it by hand.
            </Alert>
          )}
          {job.activeRun !== null && <ActiveRunCard run={job.activeRun} />}
          <JobHistory jobId={job.id} />
        </div>
        <JobDetails job={job} />
      </div>
      {actions.dialogs}
    </>
  );
}

/** `/jobs/:jobId`: one sync job: its latest outcome, the run in progress, its runs and its settings. */
export function JobPage() {
  const { jobId = "" } = useParams();
  const job = useJob(jobId);
  const data = job.data;
  if (data !== undefined) return <JobView job={data} />;
  return (
    <>
      <PageHeader title="Sync job" />
      {job.isPending && <PageLoading label="Loading sync job…" />}
      {job.isError && <PageError title="Couldn't load the sync job" error={job.error} onRetry={() => void job.refetch()} />}
    </>
  );
}
